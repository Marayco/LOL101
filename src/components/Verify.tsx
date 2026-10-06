import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Lock,
  Inbox,
  Wifi,
  WifiOff,
} from "lucide-react";
import {
  annotate,
  confirmedTeamColors,
  latestAnnotation,
  frameAnswerComplete,
  unknownLabels,
  recordedPrediction,
  verificationBundleSchema,
  verificationLabelsSchema,
  verifyMedia,
  type VerificationBundle,
  type VerificationLabels,
} from "../../shared/verification";
import {
  readVerification,
  storeVerification,
  listBatches,
  readBatchState,
  recordCompletionReceipt,
} from "../../shared/verification-store";
import {
  annotationDigest,
  firstUnsavedFrame,
  savedFrameCount,
  type BatchSummary,
  type BatchState,
} from "../../shared/verification-batch";
import { reviewInboxSchema } from "../../shared/review-inbox";
import { receiveInboxReviews } from "../../shared/verification-sync";
import { completedReviewZip } from "../../shared/verification-zip";
import {
  listDatasetSync,
  queueCompletedDataset,
  retryDatasetSync,
  sendDatasetSync,
  datasetSyncMessage,
  type DatasetSyncState,
} from "../../shared/completed-dataset-sync";
import { VerifyPoints } from "./VerifyPoints";
import { VerifyRegions } from "./VerifyRegions";
import { ReviewDeliverySettings } from "./ReviewDeliverySettings";
import type { ReviewDeliveryStatus } from "../../shared/review-delivery";
import "./Verify.css";
const key = "101-verification-v1";
const equal = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const get = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const put = (k: string, v: string | null) => {
  try {
    v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v);
    return true;
  } catch {
    return false;
  }
};
const cursorKey = (id: string) => `${key}-cursor:${encodeURIComponent(id)}`;
const draftKey = (
  b: VerificationBundle,
  f: VerificationBundle["frames"][number],
) => `${key}-draft:${encodeURIComponent(b.id)}:${encodeURIComponent(f.id)}`;
const words: Record<string, string> = {
  unknown: "Can't tell",
  ambiguous: "Unsure",
  visible: "Yes",
  absent: "No",
  observed: "Used",
  not_observed: "Not seen",
};
type Team = keyof VerificationLabels["minions"];
function newFrameLabels() {
  const labels = unknownLabels();
  labels.minions.unassigned = {
    certainty: "counted",
    value: 0,
    color: "unknown",
  };
  return labels;
}
function changedFields(a: VerificationLabels, b: VerificationLabels) {
  const out: string[] = [];
  for (const team of ["ally", "enemy", "unassigned"] as const)
    for (const field of ["certainty", "value", "color"] as const)
      if (a.minions[team][field] !== b.minions[team][field])
        out.push(`minions.${team}.${field}`);
  for (const k of ["garen", "notes"] as const) if (a[k] !== b[k]) out.push(k);
  if (!equal(a.localization, b.localization)) out.push("localization");
  if (!equal(a.regionAnswers, b.regionAnswers)) out.push("regionAnswers");
  return out;
}
const historyStatus = (b: BatchSummary) =>
  b.acceptedElsewhere
    ? "Completed on phone/Mac · source and archive verified"
    : b.state.origin === "legacy"
      ? "Earlier review · saved locally"
      : b.state.receipt
        ? "Logged on Mac"
        : b.state.request
          ? "Pending Mac confirmation"
          : "Completed locally · no server batch";
export function Verify() {
  const [regionSelection, setRegionSelection] = useState<{
    frameKey: string;
    id: string;
  }>();
  const deliveryBridge = window.desktop101?.reviewDelivery;
  const [delivery, setDelivery] = useState<ReviewDeliveryStatus>();
  useEffect(() => {
    if (!deliveryBridge) return;
    let active = true,
      revision = 0;
    void deliveryBridge
      .status()
      .then((s) => {
        if (active && revision === 0) setDelivery(s);
      })
      .catch(() => {});
    const unsubscribe = deliveryBridge.subscribe((s) => {
      revision++;
      if (active) setDelivery(s);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [deliveryBridge]);
  const [batches, setBatches] = useState<BatchSummary[]>([]),
    [bundle, setBundle] = useState<VerificationBundle>(),
    [index, setIndex] = useState(0),
    [labels, setLabels] = useState(unknownLabels),
    [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(false),
    [draftBackedUp, setDraftBackedUp] = useState(false),
    [revealed, setRevealed] = useState<string>(),
    [notice, setNotice] = useState(""),
    [connection, setConnection] = useState<
      "checking" | "connected" | "offline" | "unpaired"
    >("checking"),
    [unavailable, setUnavailable] = useState(0),
    [recoveryId, setRecoveryId] = useState("");
  const [datasets, setDatasets] = useState<Record<string, DatasetSyncState>>(
      {},
    ),
    [syncingDataset, setSyncingDataset] = useState<string>();
  const datasetSending = useRef(false);
  const busyRef = useRef(false),
    bundleRef = useRef<VerificationBundle | undefined>(undefined),
    comparisonRef = useRef<HTMLDivElement>(null),
    answered = useRef<string[]>([]),
    syncState = useRef({ cursor: 0, verified: new Set<string>() }),
    generation = useRef(0),
    submissionCursor = useRef(0);
  useEffect(() => {
    if (!deliveryBridge || !delivery?.enabled || !delivery.enabledSince) return;
    let active = true;
    // Recover a final completion interrupted between its durable local lock
    // and outbox enqueue. The main process enforces the opt-in time boundary.
    void (async () => {
      for (const b of batches
        .filter(
          (b) =>
            b.state.request &&
            b.state.phase === "completed" &&
            !delivery.batches[b.id] &&
            Date.parse(b.state.lockedAt!) >= Date.parse(delivery.enabledSince!),
        )
        .slice(0, 8)) {
        if (!active) break;
        const value = await readVerification(b.id),
          state = await readBatchState(b.id);
        if (active) await deliveryBridge.enqueue(value, state);
      }
    })().catch(() => {});
    return () => {
      active = false;
    };
  }, [batches, delivery?.enabled, delivery?.enabledSince, deliveryBridge]);
  async function refresh() {
    const rows = await listBatches();
    setBatches(rows);
    await listDatasetSync()
      .then((entries) =>
        setDatasets(
          Object.fromEntries(entries.map((e) => [e.request.reviewId, e])),
        ),
      )
      .catch(() => {});
    return rows;
  }
  async function deliverDatasets(signal: AbortSignal, ids?: string[]) {
    if (datasetSending.current) return;
    datasetSending.current = true;
    try {
      const pending =
        ids ??
        (await listDatasetSync())
          .filter(
            (e) =>
              e.phase !== "accepted" &&
              e.attempts < 5 &&
              e.nextAt <= Date.now(),
          )
          .slice(0, 1)
          .map((e) => e.request.reviewId);
      for (const id of pending) {
        signal.throwIfAborted();
        setSyncingDataset(id);
        const state = await sendDatasetSync(id, signal, (e) =>
          setDatasets((current) => ({ ...current, [id]: e })),
        );
        if (state) setDatasets((current) => ({ ...current, [id]: state }));
      }
    } finally {
      datasetSending.current = false;
      setSyncingDataset(undefined);
    }
  }
  async function syncAnswers(id: string) {
    if (datasetSending.current || busyRef.current) return;
    try {
      await queueCompletedDataset(id);
      await retryDatasetSync(id);
      await deliverDatasets(new AbortController().signal, [id]);
      await refresh();
    } catch (e) {
      setNotice(
        e instanceof Error
          ? e.message
          : "Sync could not be queued. Your original answers remain unchanged.",
      );
    }
  }
  useEffect(() => {
    if (revealed) {
      comparisonRef.current?.focus({ preventScroll: true });
      comparisonRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [revealed]);
  function selectFrame(b: VerificationBundle, i: number, readOnly = false) {
    answered.current = [];
    const f = b.frames[i],
      saved = latestAnnotation(b, f.id);
    let value =
        saved?.labels ?? (f.regionReview ? unknownLabels() : newFrameLabels()),
      recovered = false;
    const raw = get(draftKey(b, f));
    if (raw && !readOnly)
      try {
        const d = JSON.parse(raw),
          parsed = verificationLabelsSchema.parse(d.labels);
        if (
          equal(d.provenance, f.provenance) &&
          (!equal(parsed, value) ||
            (Array.isArray(d.answeredFields) && d.answeredFields.length))
        ) {
          value = parsed;
          recovered = true;
          answered.current = Array.isArray(d.answeredFields)
            ? d.answeredFields
                .filter(
                  (v: unknown): v is string =>
                    typeof v === "string" &&
                    v.length <= 80 &&
                    !v.startsWith("abilities."),
                )
                .slice(0, 40)
            : [];
        }
      } catch {
        /* Keep invalid recovery data; never replace saved labels. */
      }
    setIndex(i);
    setLabels(value);
    setDirty(recovered);
    setDraftBackedUp(recovered);
    setRevealed(readOnly ? f.id : undefined);
    put(cursorKey(b.id), String(i));
    if (recovered)
      setNotice("Unsaved answers restored. Save them to continue.");
  }
  async function load(value: unknown, importing = false) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    const token = ++generation.current;
    try {
      const incoming = await verifyMedia(verificationBundleSchema.parse(value));
      const next = await storeVerification(incoming);
      const rows = await refresh();
      if (token !== generation.current) return;
      const row = rows.find((r) => r.id === next.id)!;
      syncState.current.verified.add(next.id);
      setNotice("");
      if (row.state.phase === "completed" || row.acceptedElsewhere) {
        setBundle(undefined);
        bundleRef.current = undefined;
        put(key + "-active-batch", null);
        setRecoveryId(next.id);
        setNotice(
          row.acceptedElsewhere
            ? "Completed on phone/Mac. Local answers and drafts are preserved."
            : "This batch is already reviewed and locked in Completed history.",
        );
        return;
      }
      const cursor = Number(
        get(cursorKey(next.id)) ?? get(key + "-cursor") ?? 0,
      );
      const savedCursor = Math.min(
        next.frames.length - 1,
        Math.max(0, Number.isFinite(cursor) ? Math.trunc(cursor) : 0),
      );
      const unsaved = firstUnsavedFrame(next);
      const i = get(draftKey(next, next.frames[savedCursor]))
        ? savedCursor
        : unsaved >= 0
          ? unsaved
          : savedCursor;
      bundleRef.current = next;
      setBundle(next);
      put(key + "-active-batch", next.id);
      setRecoveryId(next.id);
      selectFrame(next, i);
      if (importing)
        setNotice("Backup restored. Earlier saved answers are preserved.");
    } catch (e) {
      setNotice(
        e instanceof Error
          ? e.message
          : "Could not open this batch. Saved answers are unchanged.",
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function openBatch(id: string) {
    try {
      await load(await readVerification(id));
    } catch {
      setNotice("This batch could not be opened. Saved answers are unchanged.");
    }
  }
  useEffect(() => {
    let active = true;
    void refresh()
      .then(async (rows) => {
        if (!active) return;
        const id = get(key + "-active-batch");
        if (id && rows.some((r) => r.id === id && r.state.phase === "active"))
          await load(await readVerification(id));
      })
      .catch(() => {
        if (active)
          setNotice(
            "Saved batches could not be opened. Recovery backups are available below.",
          );
      });
    return () => {
      active = false;
      generation.current++;
    };
  }, []);
  async function deliverCompletions(signal: AbortSignal) {
    const rows = await listBatches(),
      pending = rows.filter((b) => b.state.request && !b.state.receipt);
    const start = submissionCursor.current % Math.max(1, pending.length);
    for (let n = 0; n < Math.min(3, pending.length); n++) {
      const b = pending[(start + n) % pending.length];
      submissionCursor.current = start + n + 1;
      try {
        const response = await fetch("/api/verify/completions", {
          method: "POST",
          headers: {
            "x-101-client": "protocol-v1",
            "content-type": "application/json",
          },
          body: JSON.stringify(b.state.request),
          signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        });
        if (!response.ok) continue;
        await recordCompletionReceipt(b.id, await response.json());
      } catch {
        signal.throwIfAborted();
      }
    }
  }
  useEffect(() => {
    let active = true,
      syncing = false;
    const abort = new AbortController();
    const sync = async () => {
      if (syncing || busyRef.current) return;
      syncing = true;
      try {
        const response = await fetch("/api/verify/inbox", {
          headers: { "x-101-client": "protocol-v1" },
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
        });
        if (!response.ok) throw Error("Inbox unavailable");
        const result = reviewInboxSchema.parse(await response.json());
        if (!active) return;
        setConnection(result.state);
        if (result.state === "connected") {
          const received = await receiveInboxReviews(
            result.reviews,
            syncState.current,
            abort.signal,
          );
          if (!active) return;
          setUnavailable(received.unavailable);
          await deliverCompletions(abort.signal);
          await deliverDatasets(abort.signal);
        }
        if (active) await refresh();
      } catch {
        if (active) setConnection("offline");
      } finally {
        syncing = false;
      }
    };
    void sync();
    const timer = setInterval(() => void sync(), 15000);
    return () => {
      active = false;
      abort.abort();
      clearInterval(timer);
    };
  }, []);
  const frame = bundle?.frames[index],
    saved = bundle && frame ? latestAnnotation(bundle, frame.id) : undefined,
    reviewed = bundle ? savedFrameCount(bundle) : 0,
    colors = bundle && confirmedTeamColors(bundle),
    current = batches.find((r) => r.id === bundle?.id);
  const regionFrameKey = `${bundle?.id}:${frame?.id}`;
  const activeRegionId =
    frame?.regionReview?.regions.find(
      (r) =>
        regionSelection?.frameKey === regionFrameKey &&
        r.id === regionSelection.id,
    )?.id ??
    frame?.regionReview?.regions.find(
      (r) => !labels.regionAnswers?.some((a) => a.regionId === r.id),
    )?.id ??
    frame?.regionReview?.regions[0]?.id;
  function checkpoint(value: VerificationLabels) {
    if (!bundle || !frame || current?.acceptedElsewhere) return;
    const changed =
      !equal(value, saved?.labels ?? unknownLabels()) ||
      answered.current.length > 0;
    setDirty(changed);
    setRevealed(undefined);
    const backed = put(
      draftKey(bundle, frame),
      changed
        ? JSON.stringify({
            provenance: frame.provenance,
            labels: value,
            answeredFields: answered.current,
          })
        : null,
    );
    setDraftBackedUp(backed && changed);
    if (!backed)
      setNotice(
        "Draft backup failed. Keep this window open and save your answers.",
      );
  }
  function edit(update: Partial<VerificationLabels>, fields?: string[]) {
    if (
      busyRef.current ||
      current?.state.phase === "completed" ||
      Boolean(current?.acceptedElsewhere)
    )
      return;
    const next = { ...labels, ...update };
    answered.current = [
      ...new Set([
        ...answered.current,
        ...(fields ?? changedFields(labels, next)),
      ]),
    ];
    setLabels(next);
    checkpoint(next);
  }
  function setCount(team: Team, answer: string) {
    edit(
      {
        minions: {
          ...labels.minions,
          [team]: {
            ...labels.minions[team],
            certainty:
              answer === "unknown" || answer === "ambiguous"
                ? answer
                : "counted",
            value:
              answer === "unknown" || answer === "ambiguous"
                ? null
                : Number(answer),
          },
        },
      },
      [`minions.${team}.certainty`, `minions.${team}.value`],
    );
  }
  function reviewerIdentity() {
    let id = get(key + "-reviewer");
    if (
      !id ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        id,
      )
    ) {
      id = crypto.randomUUID();
      put(key + "-reviewer", id);
    }
    return id;
  }
  async function save(action: "compare" | "next" | "finish") {
    if (
      !bundle ||
      !frame ||
      busyRef.current ||
      current?.state.phase === "completed" ||
      Boolean(current?.acceptedElsewhere)
    )
      return;
    busyRef.current = true;
    setBusy(true);
    setNotice("Saving answers…");
    try {
      let next =
        dirty || !saved
          ? annotate(bundle, frame.id, labels, new Date().toISOString(), {
              reviewerId: reviewerIdentity(),
              reviewedMedia: "frame_only",
              editedFields: changedFields(
                saved?.labels ?? unknownLabels(),
                labels,
              ),
              answeredFields: answered.current,
            })
          : bundle;
      const finish =
        action !== "compare" && savedFrameCount(next) === next.frames.length;
      const state = await readBatchState(next.id);
      const request =
        finish && state?.packet
          ? {
              schema: 1 as const,
              completionId: crypto.randomUUID(),
              reviewId: next.id,
              packetId: state.packet.packetId,
              packetSha256: state.packet.sha256,
              reviewerId: reviewerIdentity(),
              completedAt: new Date().toISOString(),
              frameCount: next.frames.length,
              annotationCount: next.annotations.length,
              annotationsSha256: await annotationDigest(next),
            }
          : undefined;
      next = await storeVerification(
        next,
        true,
        finish ? { request } : undefined,
      );
      bundleRef.current = next;
      setBundle(next);
      setDirty(false);
      answered.current = [];
      put(draftKey(next, frame), null);
      await refresh().catch(() => {});
      if (finish) {
        if (deliveryBridge) {
          void readBatchState(next.id)
            .then((state) => deliveryBridge.enqueue(next, state))
            .catch(() => {
              // Completion is already durable. Recovery retries enqueue when this view reopens.
            });
        }
        bundleRef.current = undefined;
        setBundle(undefined);
        put(key + "-active-batch", null);
        setNotice(
          `Batch completed · ${next.frames.length} frames saved and locked. ${request ? "Pending Mac confirmation." : "Saved on this computer."}`,
        );
        void deliverCompletions(new AbortController().signal)
          .then(() => refresh())
          .catch(() => {});
      } else if (action === "compare") {
        setRevealed(frame.id);
        setNotice("Answers saved on this computer.");
      } else {
        const remaining = firstUnsavedFrame(next, index);
        if (remaining >= 0) selectFrame(next, remaining);
        setNotice("Answers saved. Continue with this unreviewed frame.");
      }
    } catch (e) {
      if (e instanceof Error && e.message.includes("locked")) {
        bundleRef.current = undefined;
        setBundle(undefined);
        put(key + "-active-batch", null);
        setDirty(false);
        await refresh();
      }
      setNotice(
        e instanceof Error && e.message.includes("locked")
          ? e.message
          : "Answers were not saved. Your edits are still here. Retry Save & next.",
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  function navigate(i: number) {
    if (
      !bundle ||
      busyRef.current ||
      dirty ||
      i < 0 ||
      i >= bundle.frames.length
    )
      return;
    selectFrame(
      bundle,
      i,
      current?.state.phase === "completed" ||
        Boolean(current?.acceptedElsewhere),
    );
    setNotice("");
  }
  function showQueue() {
    if ((dirty && !current?.acceptedElsewhere) || busyRef.current) return;
    if (current?.acceptedElsewhere) setDirty(false); // Backed-up local draft stays untouched.
    bundleRef.current = undefined;
    setBundle(undefined);
    put(key + "-active-batch", null);
    setNotice("");
    void refresh();
  }
  async function viewCompleted(id: string) {
    if (busyRef.current || dirty) return;
    const value = await verifyMedia(
      verificationBundleSchema.parse(await readVerification(id)),
    );
    const state = await readBatchState(id);
    if (state?.phase !== "completed") return;
    bundleRef.current = value;
    setBundle(value);
    selectFrame(value, 0, true);
    setNotice("Completed batch · read only. Its saved answers remain locked.");
  }
  async function exportCompletedZip(id: string) {
    if (busyRef.current) return;
    try {
      const value = await verifyMedia(
        verificationBundleSchema.parse(await readVerification(id)),
      );
      const state = await readBatchState(id);
      if (!state)
        throw Error(
          "Completed batch state is unavailable. Saved answers are unchanged.",
        );
      const bytes = completedReviewZip(value, state);
      const url = URL.createObjectURL(
        new Blob([bytes], { type: "application/zip" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = "101-completed-review.zip";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(
        "Completed ZIP exported: answers, stills and provenance. Nothing was sent.",
      );
    } catch (e) {
      setNotice(
        e instanceof Error
          ? e.message
          : "ZIP export failed. Saved answers are unchanged.",
      );
    }
  }
  async function exportReview() {
    if (busyRef.current) return;
    try {
      const raw = bundle ?? (await readVerification(recoveryId));
      if (!raw) return;
      let value = verificationBundleSchema.parse(raw);
      if (bundle && frame && dirty)
        value = annotate(bundle, frame.id, labels, new Date().toISOString(), {
          reviewerId: reviewerIdentity(),
          reviewedMedia: "frame_only",
          editedFields: changedFields(saved?.labels ?? unknownLabels(), labels),
          answeredFields: answered.current,
        });
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(value, null, 2)], {
          type: "application/json",
        }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = `101-verify-${value.id}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(
        dirty
          ? "Backup exported, including unsaved answers. They remain unsaved locally."
          : "Backup exported with original media and every saved label revision.",
      );
    } catch {
      setNotice("Backup could not be exported. Saved data is unchanged.");
    }
  }
  const countControl = (team: Team, title: string) => (
    <label className={`verify-count verify-count-${team}`}>
      {title}
      <span className="verify-number-control">
        <button
          type="button"
          aria-label={`Decrease ${title} count`}
          disabled={busy || labels.minions[team].value === 0}
          onClick={() =>
            setCount(
              team,
              String(Math.max(0, (labels.minions[team].value ?? 1) - 1)),
            )
          }
        >
          −
        </button>
        <input
          type="number"
          min={0}
          max={40}
          step={1}
          aria-label={`${title} count`}
          value={labels.minions[team].value ?? ""}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (!e.target.value) setCount(team, "unknown");
            else if (Number.isInteger(n) && n >= 0 && n <= 40)
              setCount(team, String(n));
          }}
        />
        <button
          type="button"
          aria-label={`Increase ${title} count`}
          disabled={busy || labels.minions[team].value === 40}
          onClick={() =>
            setCount(
              team,
              String(Math.min(40, (labels.minions[team].value ?? -1) + 1)),
            )
          }
        >
          +
        </button>
      </span>
      <span className="verify-certainty-control">
        <button
          type="button"
          aria-label={`Can't tell: ${title}`}
          aria-pressed={labels.minions[team].certainty === "unknown"}
          onClick={() => setCount(team, "unknown")}
        >
          Can't tell
        </button>
        <button
          type="button"
          aria-label={`Partly hidden / unsure: ${title}`}
          aria-pressed={labels.minions[team].certainty === "ambiguous"}
          onClick={() => setCount(team, "ambiguous")}
        >
          Unsure
        </button>
      </span>
    </label>
  );
  const prediction = frame && recordedPrediction(frame);
  const comparisonAvailable =
    !!prediction &&
    (Object.values(prediction.minions ?? {}).some(
      (n) => typeof n === "number",
    ) ||
      ["visible", "absent"].includes(prediction.garen ?? ""));
  // 0.1.61 retained readiness/reason alongside the exact frame, but no count record.
  // Show those raw observations without promoting unbound legacy counts to predictions.
  const observation =
    prediction ??
    (frame?.predictions &&
    typeof frame.predictions.ready === "boolean" &&
    typeof frame.predictions.reason === "string"
      ? {
          ready: frame.predictions.ready,
          reason: frame.predictions.reason.slice(0, 500),
        }
      : undefined);
  const humanCount = (team: Team) =>
    labels.minions[team].certainty === "counted"
      ? labels.minions[team].value
      : words[labels.minions[team].certainty];
  const regionsAnswered =
    !frame?.regionReview ||
    frame.regionReview.regions.every((r) =>
      labels.regionAnswers?.some((a) => a.regionId === r.id),
    );
  const savedComplete = !!frame && frameAnswerComplete(frame, saved?.labels);

  return (
    <section className="verify-page" aria-label="Verify perception">
      <div className="verify-heading">
        <div>
          <span className="verify-eyebrow">PERCEPTION REVIEW</span>
          <h1 id="phase-heading" tabIndex={-1}>
            {bundle ? "Review batch" : "Your review queue"}
          </h1>
          <p>
            {bundle
              ? frame?.regionReview
                ? "Classify one pointed target at a time, then save. Skip a target you cannot judge."
                : "Label this still. Save your answer, then move to the next unreviewed frame."
              : "New batches arrive from your Mac. Completed work stays locked in history."}
          </p>
        </div>
        <div
          className={`verify-connection ${connection === "connected" ? "is-online" : ""}`}
          role="status"
        >
          {connection === "connected" ? (
            <Wifi size={14} />
          ) : (
            <WifiOff size={14} />
          )}
          <span>
            {connection === "connected"
              ? "Mac connected"
              : connection === "checking"
                ? "Checking Mac…"
                : connection === "unpaired"
                  ? "Mac not connected"
                  : "Mac offline"}
          </span>
        </div>
      </div>
      {deliveryBridge && delivery && (
        <ReviewDeliverySettings bridge={deliveryBridge} status={delivery} />
      )}
      {connection !== "connected" && connection !== "checking" && (
        <p className="verify-offline">
          {connection === "unpaired"
            ? "Use MacBook connection to connect your existing Host."
            : "Keep the Mac awake with its review Host running to receive new batches."}{" "}
          Downloaded batches and saved answers work offline.
        </p>
      )}
      {unavailable > 0 && (
        <p className="verify-offline">
          Some review media is unavailable. Other batches still arrive; missing
          media retries automatically.
        </p>
      )}
      {notice && (
        <p className="verify-notice" role="status">
          {notice}
        </p>
      )}
      {!bundle && (
        <>
          <div className="verify-queue-heading">
            <h2>Ready to review</h2>
            <span>
              {batches.filter((b) => b.status !== "completed").length} available
              {batches.filter((b) => b.status !== "completed").length === 1
                ? "batch"
                : "batches"}
            </span>
          </div>
          <div className="verify-queue">
            {batches
              .filter((b) => b.status !== "completed")
              .sort(
                (a, b) =>
                  Number(a.status === "new") - Number(b.status === "new"),
              )
              .map((b) => (
                <article
                  className="verify-batch-card"
                  key={b.id}
                  aria-label={`Batch ${b.id}`}
                >
                  <div className="verify-batch-icon">
                    <Inbox size={21} />
                  </div>
                  <div className="verify-batch-info">
                    <span className={`verify-badge is-${b.status}`}>
                      {b.status === "new"
                        ? "New"
                        : b.status === "ready"
                          ? "Ready to complete"
                          : "In progress"}
                    </span>
                    <h3>{b.title}</h3>
                    <p className="verify-batch-id">{b.id}</p>
                    <p>
                      <strong>{b.saved}</strong> saved ·{" "}
                      <strong>{b.remaining}</strong> remaining · {b.total}{" "}
                      frames
                    </p>
                    <progress
                      aria-label={`Batch progress ${b.id}`}
                      value={b.saved}
                      max={b.total}
                    />
                  </div>
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() => void openBatch(b.id)}
                  >
                    {b.status === "new" ? "Start batch" : "Continue batch"}
                    <ChevronRight size={16} />
                  </button>
                </article>
              ))}
            {!batches.some((b) => b.status !== "completed") && (
              <div className="verify-empty">
                <Check size={27} />
                <h3>
                  {batches.length
                    ? "You’re all caught up"
                    : "Waiting for your first batch"}
                </h3>
                <p>
                  {batches.length
                    ? "Completed batches are logged below. New stills will appear here automatically."
                    : "Keep the Mac Host running. New stills will appear here automatically."}
                </p>
              </div>
            )}
          </div>
          <div className="verify-history-heading">
            <h2>Completed history</h2>
            <span>
              <Lock size={13} /> Locked answers
            </span>
          </div>
          <div className="verify-history">
            {batches
              .filter((b) => b.status === "completed")
              .map((b) => (
                <article
                  key={b.id}
                  className="verify-history-row"
                  aria-label={`Completed batch ${b.id}`}
                >
                  <div className="verify-history-check">
                    <Check size={17} />
                  </div>
                  <div>
                    <h3>{b.title}</h3>
                    <p className="verify-batch-id">{b.id}</p>
                    {b.acceptedElsewhere && (
                      <p>
                        Completed on phone/Mac ·{" "}
                        {b.acceptedElsewhere.frameCount} source frames ·{" "}
                        {b.acceptedElsewhere.annotationCount} saved records ·{" "}
                        {new Date(
                          b.acceptedElsewhere.acceptedAt,
                        ).toLocaleString()}
                        . Local Windows answers and drafts are preserved.
                      </p>
                    )}
                    {!b.acceptedElsewhere && (
                      <>
                        <p>
                          {b.total} of {b.total} frames saved ·{" "}
                          {b.state.origin === "legacy"
                            ? "Last saved"
                            : "Completed"}{" "}
                          {new Date(
                            b.state.request?.completedAt ??
                              b.lastSavedAt ??
                              b.state.lockedAt!,
                          ).toLocaleString()}
                        </p>
                        <p className="verify-log-state">
                          {historyStatus(b)}
                          {b.state.receipt &&
                            ` · ${new Date(b.state.receipt.loggedAt).toLocaleString()}`}
                        </p>
                        {b.state.origin === "legacy" && (
                          <p className="verify-history-note">
                            All frames were saved in an earlier version. No
                            submission or Mac acknowledgment is assumed.
                          </p>
                        )}
                        {b.state.request && (
                          <p className="verify-log-state" role="status">
                            {datasetSyncMessage(datasets[b.id])}
                          </p>
                        )}
                        {delivery?.batches[b.id] && (
                          <p className="verify-log-state" role="status">
                            Discord ZIP ·{" "}
                            {delivery.batches[b.id] === "delivered"
                              ? "Delivered"
                              : delivery.batches[b.id] === "uncertain"
                                ? "Uncertain · check Discord before retrying"
                                : delivery.batches[b.id]}
                          </p>
                        )}
                      </>
                    )}
                  </div>
                  {!b.acceptedElsewhere && (
                    <div className="verify-history-actions">
                      {deliveryBridge &&
                        delivery &&
                        ["failed", "uncertain"].includes(
                          delivery.batches[b.id],
                        ) && (
                          <button
                            type="button"
                            className="secondary"
                            disabled={busy || !delivery.enabled}
                            onClick={() =>
                              void deliveryBridge
                                .retry(delivery.batchKeys[b.id])
                                .catch(() =>
                                  setNotice(
                                    "ZIP retry could not be saved. Original answers remain available.",
                                  ),
                                )
                            }
                          >
                            Confirm retry Discord ZIP
                          </button>
                        )}
                      {b.state.request && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={
                            busy ||
                            Boolean(syncingDataset) ||
                            datasets[b.id]?.phase === "accepted"
                          }
                          onClick={() => void syncAnswers(b.id)}
                        >
                          {datasets[b.id]?.phase === "accepted"
                            ? "Accepted on Mac"
                            : syncingDataset === b.id
                              ? "Sending answers…"
                              : datasets[b.id]
                                ? "Retry sync"
                                : "Sync answers to Mac"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => void exportCompletedZip(b.id)}
                      >
                        Export completed ZIP
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() =>
                          void viewCompleted(b.id).catch(() =>
                            setNotice(
                              "Saved frames could not be opened. Your backup remains available.",
                            ),
                          )
                        }
                      >
                        View saved frames
                      </button>
                    </div>
                  )}
                  <Lock size={17} aria-label="Completed and locked" />
                </article>
              ))}
            {!batches.some((b) => b.status === "completed") && (
              <p className="verify-history-note">
                Finished batches will be recorded here.
              </p>
            )}
          </div>
        </>
      )}
      {bundle && frame && (
        <>
          <div className="verify-batch-bar">
            <button
              className="secondary"
              disabled={(dirty && !current?.acceptedElsewhere) || busy}
              onClick={showQueue}
            >
              <ChevronLeft size={15} /> All batches
            </button>
            <div>
              <strong>
                {current?.title ?? bundle.batch?.title ?? bundle.id}
              </strong>
              <span className="verify-batch-id">{bundle.id}</span>
            </div>
            <span
              className={`verify-badge ${current?.state.phase === "completed" || Boolean(current?.acceptedElsewhere) ? "is-completed" : "is-in_progress"}`}
            >
              {current?.acceptedElsewhere
                ? "Completed on phone/Mac · local draft retained"
                : `${reviewed} saved · ${bundle.frames.length - reviewed} remaining`}
            </span>
          </div>
          <div className="verify-progress">
            <button
              className="verify-arrow secondary"
              aria-label="Previous frame"
              disabled={index === 0 || dirty || busy}
              onClick={() => navigate(index - 1)}
            >
              <ChevronLeft size={18} />
            </button>
            <div>
              <div className="verify-position">
                <strong>
                  Frame {index + 1} of {bundle.frames.length}
                </strong>
                <span className={saved ? "is-saved" : "is-new"}>
                  {saved ? (
                    <>
                      <Check size={13} /> Already saved
                    </>
                  ) : (
                    "Not reviewed"
                  )}
                </span>
              </div>
              <input
                aria-label="Frame navigation"
                aria-valuetext={`Frame ${index + 1} of ${bundle.frames.length}, ${saved ? "saved" : "not reviewed"}`}
                type="range"
                min={1}
                max={bundle.frames.length}
                value={index + 1}
                disabled={dirty || busy}
                onChange={(e) => navigate(Number(e.target.value) - 1)}
              />
              <div
                className="verify-frame-dots"
                aria-label="Frame saved status"
              >
                {bundle.frames.map((f, i) => (
                  <button
                    key={f.id}
                    className={`${frameAnswerComplete(f, latestAnnotation(bundle, f.id)?.labels) ? "is-saved" : ""} ${i === index ? "is-current" : ""}`}
                    aria-label={`Frame ${i + 1}, ${frameAnswerComplete(f, latestAnnotation(bundle, f.id)?.labels) ? "saved" : "not reviewed"}`}
                    aria-current={i === index ? "step" : undefined}
                    disabled={dirty || busy}
                    onClick={() => navigate(i)}
                  >
                    {i + 1}
                  </button>
                ))}
              </div>
            </div>
            <button
              className="verify-arrow secondary"
              aria-label="Next frame"
              disabled={index === bundle.frames.length - 1 || dirty || busy}
              onClick={() => navigate(index + 1)}
            >
              <ChevronRight size={18} />
            </button>
          </div>
          <div className="verify-layout">
            <div className="verify-evidence">
              <div className="verify-image-heading">
                <strong>
                  {current?.state.phase === "completed" ||
                  Boolean(current?.acceptedElsewhere)
                    ? "Saved image · read only"
                    : frame.regionReview
                      ? "Review marked targets"
                      : "Label THIS image"}
                </strong>
                <span>
                  Game time {frame.provenance.gameTime.toFixed(2)}s · source
                  frame {frame.provenance.frameId}
                </span>
              </div>
              <VerifyPoints
                key={frame.id}
                frame={frame}
                activeRegionId={activeRegionId}
                value={labels.localization}
                disabled={
                  busy ||
                  current?.state.phase === "completed" ||
                  Boolean(current?.acceptedElsewhere)
                }
                onChange={(localization) =>
                  edit({ localization }, ["localization"])
                }
              />
              <details>
                <summary>Recording details</summary>
                <p>{frame.provenance.description}</p>
                <pre>{JSON.stringify(frame.provenance, null, 2)}</pre>
              </details>
            </div>
            <div className="verify-labels">
              <div
                className={`verify-save-state ${dirty ? "is-dirty" : saved ? "is-saved" : "is-new"}`}
                role="status"
              >
                {busy
                  ? "Saving…"
                  : dirty
                    ? `Unsaved answers${draftBackedUp ? " · draft backed up" : ""}`
                    : saved
                      ? `Saved · revision ${saved.revision}`
                      : "Not reviewed yet"}
              </div>
              {frame.regionReview ? (
                <VerifyRegions
                  frame={frame}
                  activeRegionId={activeRegionId!}
                  onSelectRegion={(id) =>
                    setRegionSelection({ frameKey: regionFrameKey, id })
                  }
                  value={labels.regionAnswers}
                  disabled={
                    busy ||
                    current?.state.phase === "completed" ||
                    Boolean(current?.acceptedElsewhere)
                  }
                  onChange={(regionAnswers) => {
                    setRegionSelection({
                      frameKey: regionFrameKey,
                      id: activeRegionId!,
                    });
                    edit({ regionAnswers }, ["regionAnswers"]);
                  }}
                />
              ) : (
                <fieldset
                  className="verify-form"
                  disabled={
                    busy ||
                    current?.state.phase === "completed" ||
                    Boolean(current?.acceptedElsewhere)
                  }
                >
                  <legend>Visible minions in this image</legend>
                  <p>
                    {colors
                      ? "In this recording: blue is friendly, red is enemy."
                      : "Identify friendly and enemy minions from the image. Use Can't tell when unsure."}{" "}
                    Count each identifiable minion once when its body or health
                    bar is visible. Count it once if both are visible. Choose 0
                    when none are visible, or Can't tell when unsure.
                  </p>
                  <div
                    className={`verify-counts${colors ? " has-confirmed-colors" : ""}`}
                  >
                    {countControl("ally", "Friendly minions")}
                    {countControl("enemy", "Enemy minions")}
                  </div>
                  <p className="verify-save-help">
                    0 = none visible. Can't tell = unreadable. Partly hidden /
                    unsure = visible, but no exact count.
                  </p>
                  <details className="verify-extra-count">
                    <summary>
                      Minions whose team you can't tell
                      {labels.minions.unassigned.certainty === "counted"
                        ? ` · ${labels.minions.unassigned.value}`
                        : ""}
                    </summary>
                    {countControl("unassigned", "Team unclear minions")}
                  </details>
                  <label>
                    Is Garen visible in this image?
                    <select
                      aria-label="Garen visible"
                      value={labels.garen}
                      onChange={(e) =>
                        edit({
                          garen: e.target.value as VerificationLabels["garen"],
                        })
                      }
                    >
                      {["unknown", "ambiguous", "visible", "absent"].map(
                        (v) => (
                          <option key={v} value={v}>
                            {words[v]}
                          </option>
                        ),
                      )}
                    </select>
                  </label>
                  <details className="verify-notes" key={frame.id}>
                    <summary>
                      Notes (optional){labels.notes ? " · note added" : ""}
                    </summary>
                    <label>
                      Your note
                      <textarea
                        aria-label="Review notes"
                        maxLength={2000}
                        value={labels.notes}
                        onChange={(e) => edit({ notes: e.target.value })}
                      />
                    </label>
                  </details>
                </fieldset>
              )}
              {current?.state.phase !== "completed" &&
                !current?.acceptedElsewhere && (
                  <div className="verify-actions">
                    <button
                      className="primary"
                      disabled={busy || !regionsAnswered}
                      onClick={() =>
                        void save(
                          reviewed === bundle.frames.length && !dirty
                            ? "finish"
                            : "next",
                        )
                      }
                    >
                      {reviewed === bundle.frames.length && !dirty
                        ? "Complete & lock batch"
                        : reviewed + (savedComplete ? 0 : 1) ===
                            bundle.frames.length
                          ? "Save & complete batch"
                          : "Save & next"}
                      <ChevronRight size={15} />
                    </button>
                    <button
                      className="secondary"
                      disabled={busy || !regionsAnswered}
                      title="Save this answer before seeing the original bot record"
                      onClick={() => void save("compare")}
                    >
                      {comparisonAvailable ? "Save & compare" : "Save"}
                    </button>
                    {dirty && (
                      <button
                        className="verify-discard"
                        disabled={busy}
                        onClick={() => {
                          put(draftKey(bundle, frame), null);
                          selectFrame(bundle, index);
                          setNotice(
                            "Unsaved edits discarded. Saved answers are unchanged.",
                          );
                        }}
                      >
                        Discard changes
                      </button>
                    )}
                  </div>
                )}
              <p className="verify-save-help">
                {current?.state.phase === "completed" ||
                Boolean(current?.acceptedElsewhere)
                  ? current?.acceptedElsewhere
                    ? "Completed on phone/Mac. Your local draft is retained; use All batches to return."
                    : "Completed answers are read only. Use All batches to return."
                  : dirty
                    ? "Save before changing frames or returning to the queue."
                    : reviewed === bundle.frames.length ||
                        reviewed + (savedComplete ? 0 : 1) ===
                          bundle.frames.length
                      ? "Completing this batch locks every saved answer."
                      : "Saved answers can be adjusted until you complete this batch."}
              </p>
              {!frame.regionReview &&
                revealed === frame.id &&
                !dirty &&
                saved && (
                  <div
                    ref={comparisonRef}
                    tabIndex={-1}
                    className="verify-comparison"
                    aria-label="Original detection comparison"
                  >
                    <h2>Your answers and the bot's record</h2>
                    <p>
                      Your answers are saved. Differences are not a grade; the
                      bot can be wrong.
                    </p>
                    {prediction?.detectionScope && (
                      <p>
                        Original detector scanned the gameplay region; these are
                        model observations, not ground truth.
                      </p>
                    )}
                    {observation && (
                      <p>
                        Recorded perception status:{" "}
                        {observation.ready === undefined
                          ? "Not recorded"
                          : observation.ready
                            ? "Ready"
                            : "Not ready"}
                        {observation.reason ? ` · ${observation.reason}` : ""}
                      </p>
                    )}
                    <table>
                      <thead>
                        <tr>
                          <th>Image question</th>
                          <th>You</th>
                          <th>Bot recorded</th>
                          <th>Difference</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(["ally", "enemy", "unassigned"] as const).map(
                          (team) => {
                            const bot = prediction?.minions?.[team],
                              human = labels.minions[team];
                            return (
                              <tr key={team}>
                                <th>
                                  {team === "ally"
                                    ? "Friendly minions"
                                    : team === "enemy"
                                      ? "Enemy minions"
                                      : "Team unclear"}
                                </th>
                                <td>{humanCount(team)}</td>
                                <td>
                                  {bot === null
                                    ? "Can't tell (bot)"
                                    : (bot ?? "Not recorded")}
                                </td>
                                <td>
                                  {bot == null
                                    ? "—"
                                    : human.certainty !== "counted"
                                      ? "Can't compare"
                                      : human.value === bot
                                        ? "Same count"
                                        : `You counted ${Math.abs(human.value! - bot)} ${human.value! > bot ? "more" : "fewer"}`}
                                </td>
                              </tr>
                            );
                          },
                        )}
                        <tr>
                          <th>Garen visible</th>
                          <td>{words[labels.garen]}</td>
                          <td>
                            {prediction?.garen
                              ? words[prediction.garen]
                              : "Not recorded"}
                          </td>
                          <td>
                            {prediction?.garen &&
                            ["visible", "absent"].includes(labels.garen) &&
                            ["visible", "absent"].includes(prediction.garen)
                              ? labels.garen === prediction.garen
                                ? "Same answer"
                                : "Different answer"
                              : "—"}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                    {prediction && (
                      <p>
                        Original record: frame {prediction.frameId}, same
                        captured image. No detector replay.
                      </p>
                    )}
                    {!prediction && (
                      <p>
                        This review does not include original bot counts.
                        Missing values are not zero.
                      </p>
                    )}
                    <details>
                      <summary>Original recorded prediction details</summary>
                      <pre>
                        {JSON.stringify(
                          frame.predictions ?? { status: "not recorded" },
                          null,
                          2,
                        )}
                      </pre>
                      {prediction && (
                        <p>
                          Source: {prediction.sourceFile} · SHA-256{" "}
                          {prediction.sourceSha256}
                        </p>
                      )}
                    </details>
                  </div>
                )}{" "}
            </div>
          </div>
        </>
      )}
      <details className="verify-recovery">
        <summary>Recovery & backups</summary>
        <p>
          Use only to recover or keep a portable copy. Completed batches remain
          locked; backup import cannot change their answers. Answers and source
          media stay on this computer. The completion log sends only hashes. Use
          Sync answers to Mac in completed history to send a separate copy of
          locked answers, original stills and provenance. Training never starts
          automatically.
        </p>
        <div className="verify-tools">
          <label>
            Backup batch
            <select
              aria-label="Backup batch"
              value={bundle?.id ?? recoveryId}
              disabled={busy || dirty || Boolean(bundle)}
              onChange={(e) => setRecoveryId(e.target.value)}
            >
              <option value="">Choose batch</option>
              {batches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.title} ·{" "}
                  {b.status === "completed" ? "Completed" : "Unfinished"}
                </option>
              ))}
            </select>
          </label>
          <button
            className="secondary"
            disabled={busy || (!bundle && !recoveryId)}
            onClick={() => void exportReview()}
          >
            Export backup
          </button>
          <label>
            Restore a backup
            <input
              aria-label="Import review JSON"
              type="file"
              accept=".json,application/json"
              disabled={busy || dirty}
              onChange={async (e) => {
                const input = e.currentTarget,
                  f = input.files?.[0];
                if (!f) return;
                if (f.size > 25000000) {
                  setNotice("Review is too large (25 MB limit).");
                  input.value = "";
                  return;
                }
                try {
                  await load(JSON.parse(await f.text()), true);
                } catch {
                  setNotice(
                    "Invalid review file. Saved answers are unchanged.",
                  );
                } finally {
                  input.value = "";
                }
              }}
            />
          </label>
        </div>
      </details>
    </section>
  );
}
