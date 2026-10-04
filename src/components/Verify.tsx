import { useEffect, useRef, useState } from "react";
import {
  annotate,
  confirmedTeamColors,
  latestAnnotation,
  unknownLabels,
  recordedPrediction,
  reviewedAbilityValue,
  verificationBundleSchema,
  verificationLabelsSchema,
  verifyMedia,
  type VerificationBundle,
  type VerificationLabels,
} from "../../shared/verification";
import {
  readVerification,
  listVerifications,
  storeVerification,
} from "../../shared/verification-store";
import { reviewInboxSchema } from "../../shared/review-inbox";
import {
  receiveInboxReviews,
  type InboxRow,
} from "../../shared/verification-sync";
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
function changedFields(a: VerificationLabels, b: VerificationLabels) {
  const out: string[] = [];
  for (const team of ["ally", "enemy", "unassigned"] as const)
    for (const field of ["certainty", "value", "color"] as const)
      if (a.minions[team][field] !== b.minions[team][field])
        out.push(`minions.${team}.${field}`);
  for (const k of ["Q", "W", "E", "R"] as const)
    if (a.abilities[k] !== b.abilities[k]) out.push(`abilities.${k}`);
  for (const k of ["garen", "notes"] as const) if (a[k] !== b[k]) out.push(k);
  return out;
}

export function Verify() {
  const [bundle, setBundle] = useState<VerificationBundle>();
  const [index, setIndex] = useState(0);
  const [labels, setLabels] = useState(unknownLabels);
  const [notice, setNotice] = useState(
    "Your review inbox checks the connected Mac Host for new examples.",
  );
  const [savedReviews, setSavedReviews] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [draftBackedUp, setDraftBackedUp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [clipReviewed, setClipReviewed] = useState(false);
  const [revealed, setRevealed] = useState<string>();
  const [inbox, setInbox] = useState<InboxRow[]>(() => {
    try {
      const rows = JSON.parse(get(key + "-inbox") ?? "[]");
      return Array.isArray(rows)
        ? rows
            .filter(
              (r) =>
                typeof r.id === "string" &&
                typeof r.title === "string" &&
                Number.isFinite(Date.parse(r.date)) &&
                Number.isInteger(r.total) &&
                r.total > 0 &&
                r.total <= 100 &&
                Number.isInteger(r.reviewed) &&
                r.reviewed >= 0 &&
                r.reviewed <= r.total,
            )
            .slice(0, 64)
        : [];
    } catch {
      return [];
    }
  });
  const [inboxState, setInboxState] = useState("Checking the Mac Host…");
  const busyRef = useRef(false),
    bundleRef = useRef<VerificationBundle | undefined>(undefined);
  const epoch = useRef(0);
  const syncState = useRef({ cursor: 0, verified: new Set<string>() });
  const comparisonRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (revealed) {
      comparisonRef.current?.focus({ preventScroll: true });
      comparisonRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [revealed]);
  const answered = useRef<string[]>([]);
  function selectFrame(next: VerificationBundle, i: number) {
    answered.current = [];
    const f = next.frames[i],
      saved = latestAnnotation(next, f.id);
    let value = saved?.labels ?? unknownLabels(),
      watched = saved?.reviewedMedia === "frame_and_clip",
      recovered = false;
    const raw = get(draftKey(next, f));
    if (raw)
      try {
        const d = JSON.parse(raw),
          parsed = verificationLabelsSchema.parse(d.labels);
        if (
          equal(d.provenance, f.provenance) &&
          (!equal(parsed, value) ||
            d.clipReviewed !== watched ||
            (Array.isArray(d.answeredFields) && d.answeredFields.length > 0))
        ) {
          value = parsed;
          watched = d.clipReviewed === true && Boolean(f.clip);
          recovered = true;
          answered.current = Array.isArray(d.answeredFields)
            ? d.answeredFields
                .filter(
                  (v: unknown): v is string =>
                    typeof v === "string" && v.length <= 80,
                )
                .slice(0, 40)
            : [];
        } else put(draftKey(next, f), null);
      } catch {
        /* Invalid drafts never replace saved annotations. */
      }
    setIndex(i);
    setLabels(value);
    setClipReviewed(watched);
    setDirty(recovered);
    setRevealed(undefined);
    setDraftBackedUp(recovered);
    put(cursorKey(next.id), String(i));
    if (recovered)
      setNotice(
        "Unsaved answers restored. Check answers or Save & Next to save them.",
      );
  }
  async function load(value: unknown, resume = true) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    const generation = ++epoch.current;
    try {
      const incoming = await verifyMedia(verificationBundleSchema.parse(value));
      const next = await storeVerification(incoming);
      syncState.current.verified.add(next.id);
      if (generation !== epoch.current) return;
      const storedCursor =
        get(cursorKey(next.id)) ?? (resume ? get(key + "-cursor") : null);
      const position = Number(storedCursor);
      const i = Math.min(
        next.frames.length - 1,
        Math.max(0, Number.isFinite(position) ? Math.trunc(position) : 0),
      );
      bundleRef.current = next;
      setBundle(next);
      setSavedReviews(await listVerifications());
      setNotice(
        "Review ready. Answer for the still image, then Check answers or Save & Next.",
      );
      selectFrame(next, i);
    } catch (e) {
      if (
        value &&
        typeof value === "object" &&
        "id" in value &&
        typeof value.id === "string"
      )
        syncState.current.verified.delete(value.id);
      setNotice(
        e instanceof Error
          ? e.message
          : "Could not open this review. Your saved reviews are unchanged.",
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    let active = true;
    void readVerification()
      .then((saved) => {
        if (active && saved) return load(saved);
      })
      .then(() => listVerifications())
      .then((ids) => {
        if (active) setSavedReviews(ids);
      })
      .catch(() => {
        if (active)
          setNotice(
            "Saved reviews could not be opened. Keep your portable backup.",
          );
      });
    return () => {
      active = false;
      epoch.current++;
    };
  }, []);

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
        setInboxState(
          result.state === "connected"
            ? "Connected to the Mac Host. New examples arrive automatically."
            : "Mac Host offline or not connected. Keep the Mac Host running to receive new examples. Downloaded reviews still work.",
        );
        const { rows, unavailable } =
          result.state === "connected"
            ? await receiveInboxReviews(
                result.reviews,
                syncState.current,
                abort.signal,
              )
            : { rows: [], unavailable: 0 };
        if (!active) return;
        if (unavailable)
          setInboxState(
            "Some review media is unavailable. Other reviews still arrive; missing examples retry automatically while the Mac Host is running.",
          );
        if (rows.length)
          setInbox((previous) => {
            const merged = [
              ...new Map([...previous, ...rows].map((r) => [r.id, r])).values(),
            ].slice(-64);
            put(key + "-inbox", JSON.stringify(merged));
            return merged;
          });
        setSavedReviews(await listVerifications());
        if (!bundleRef.current && rows.length && !busyRef.current)
          await load(await readVerification(rows[0].id));
      } catch {
        if (active)
          setInboxState(
            "Mac Host unavailable. Your saved reviews and answers remain on this computer.",
          );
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
    saved = bundle && frame ? latestAnnotation(bundle, frame.id) : undefined;
  const reviewed = bundle
    ? new Set(bundle.annotations.map((a) => a.frame)).size
    : 0;
  const colors = bundle && confirmedTeamColors(bundle);
  function checkpoint(value: VerificationLabels, watched: boolean) {
    if (!bundle || !frame) return;
    const changed =
      !equal(value, saved?.labels ?? unknownLabels()) ||
      watched !== (saved?.reviewedMedia === "frame_and_clip") ||
      answered.current.length > 0;
    setDirty(changed);
    setRevealed(undefined);
    const backedUp = put(
      draftKey(bundle, frame),
      changed
        ? JSON.stringify({
            provenance: frame.provenance,
            labels: value,
            clipReviewed: watched,
            answeredFields: answered.current,
          })
        : null,
    );
    setDraftBackedUp(backedUp && changed);
    if (!backedUp)
      setNotice(
        "This computer could not back up unsaved edits. Keep this window open and save or export your answers.",
      );
  }
  function edit(update: Partial<VerificationLabels>, fields?: string[]) {
    if (busyRef.current) return;
    const next = { ...labels, ...update };
    answered.current = [
      ...new Set([
        ...answered.current,
        ...(fields ?? changedFields(labels, next)),
      ]),
    ];
    setLabels(next);
    checkpoint(next, clipReviewed);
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
  async function save(action: "compare" | "next") {
    if (!bundle || !frame || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setNotice("Saving answers…");
    try {
      let next = bundle;
      if (dirty || !saved) {
        next = annotate(bundle, frame.id, labels, new Date().toISOString(), {
          reviewerId: reviewerIdentity(),
          reviewedMedia: clipReviewed ? "frame_and_clip" : "frame_only",
          editedFields: changedFields(saved?.labels ?? unknownLabels(), labels),
          answeredFields: answered.current,
        });
        next = await storeVerification(next);
      }
      bundleRef.current = next;
      setBundle(next);
      setDirty(false);
      answered.current = [];
      put(draftKey(next, frame), null);
      setInbox((rows) => {
        const updated = rows.map((r) =>
          r.id === next.id
            ? {
                ...r,
                reviewed: new Set(next.annotations.map((a) => a.frame)).size,
              }
            : r,
        );
        put(key + "-inbox", JSON.stringify(updated));
        return updated;
      });
      setNotice(
        "Answers saved on this computer. Export a backup whenever you like.",
      );
      if (action === "compare") setRevealed(frame.id);
      if (action === "next" && index < next.frames.length - 1)
        selectFrame(next, index + 1);
    } catch {
      setNotice(
        "Answers were not saved. Your edits are still here. Retry or Export review to keep a backup.",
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
    selectFrame(bundle, i);
  }
  function exportReview() {
    if (!bundle || !frame || busyRef.current) return;
    const value = dirty
      ? annotate(bundle, frame.id, labels, new Date().toISOString(), {
          reviewerId: reviewerIdentity(),
          reviewedMedia: clipReviewed ? "frame_and_clip" : "frame_only",
          editedFields: changedFields(saved?.labels ?? unknownLabels(), labels),
          answeredFields: answered.current,
        })
      : bundle;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `101-verify-${value.id}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice(
      dirty
        ? "Backup exported, including your unsaved answers. They are still unsaved locally."
        : "Review exported with your answers, media and full correction history.",
    );
  }
  const countControl = (team: Team, title: string) => (
    <label className={`verify-count verify-count-${team}`}>
      {title}
      <select
        aria-label={`${title} count`}
        value={
          labels.minions[team].certainty === "counted"
            ? String(labels.minions[team].value)
            : labels.minions[team].certainty
        }
        onChange={(e) => setCount(team, e.target.value)}
      >
        <option value="unknown">Can't tell</option>
        <option value="ambiguous">Partly hidden / unsure</option>
        {Array.from({ length: 41 }, (_, n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </label>
  );
  const prediction = frame && recordedPrediction(frame);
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

  return (
    <section className="verify-page" aria-label="Verify perception">
      <div className="verify-heading">
        <div>
          <h1>Review what Vex sees</h1>
          <p>
            Label the still image. Check answers saves first, then shows the
            bot's original record.
          </p>
        </div>
        <button
          className="secondary"
          disabled={!bundle || busy}
          onClick={exportReview}
        >
          Export review
        </button>
      </div>
      <details className="verify-inbox">
        <summary>
          Review inbox
          {inbox.some((r) => r.reviewed === 0) ? " · new examples" : ""}
        </summary>
        <p>{inboxState}</p>
        {inbox.map((r) => (
          <button
            key={r.id}
            className="secondary"
            disabled={dirty || busy}
            onClick={() => void readVerification(r.id).then((v) => load(v))}
          >
            {r.title} · {new Date(r.date).toLocaleDateString()} ·{" "}
            {r.reviewed === 0
              ? "New / unreviewed"
              : `${r.reviewed}/${r.total} saved`}
          </button>
        ))}
        <div className="verify-tools">
          <label>
            Saved reviews
            <select
              aria-label="Saved reviews"
              disabled={dirty || busy}
              value={bundle?.id ?? ""}
              onChange={(e) => {
                if (e.target.value)
                  void readVerification(e.target.value).then((v) =>
                    load(v, false),
                  );
              }}
            >
              <option value="">Choose review</option>
              {savedReviews.map((id) => (
                <option key={id}>{id}</option>
              ))}
            </select>
          </label>
        </div>
        <details>
          <summary>Import a backup</summary>
          <label>
            Choose review file
            <input
              aria-label="Import review JSON"
              type="file"
              accept=".json,application/json"
              disabled={dirty || busy}
              onChange={async (e) => {
                const input = e.currentTarget,
                  f = input.files?.[0];
                if (!f) return;
                if (f.size > 25_000_000) {
                  setNotice("Review is too large (25 MB limit).");
                  input.value = "";
                  return;
                }
                try {
                  await load(JSON.parse(await f.text()), false);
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
        </details>
      </details>
      <p role="status" className="verify-notice">
        {notice}
      </p>
      {!bundle && (
        <div className="verify-empty">
          <h2>Your examples will appear here</h2>
          <p>
            Keep the Mac Host running and connected to receive prepared reviews.
            Once downloaded, you can review them offline. Import a backup from
            the inbox menu if needed.
          </p>
        </div>
      )}
      {bundle && frame && (
        <>
          <div className="verify-progress">
            <button
              className="secondary"
              disabled={index === 0 || dirty || busy}
              onClick={() => navigate(index - 1)}
            >
              Previous frame
            </button>
            <div>
              <strong>
                Frame {index + 1} of {bundle.frames.length}
              </strong>
              <span>
                {reviewed} of {bundle.frames.length} frames saved
              </span>
              <progress
                aria-label="Review progress"
                value={reviewed}
                max={bundle.frames.length}
              />
            </div>
            <button
              className="secondary"
              disabled={index === bundle.frames.length - 1 || dirty || busy}
              onClick={() => navigate(index + 1)}
            >
              Skip to next frame
            </button>
          </div>
          {reviewed === bundle.frames.length && !dirty && (
            <div className="verify-complete" role="status">
              Review complete · all {reviewed} frames saved. Export review to
              share your answers.
            </div>
          )}
          <div className="verify-layout">
            <div className="verify-evidence">
              <div className="verify-image-heading">
                <strong>Label THIS image</strong>
                <span>
                  Game time {frame.provenance.gameTime.toFixed(2)}s · frame{" "}
                  {frame.provenance.frameId}
                </span>
              </div>
              <img
                src={frame.image}
                alt={`Mac test ${frame.provenance.session}, frame ${frame.provenance.frameId}`}
              />
              {frame.clip && (
                <details className="verify-clip">
                  <summary>
                    Optional clip context · answers above refer to the still
                    image
                  </summary>
                  <p>
                    Minions can move during this clip. Keep image counts tied to
                    the still above. Clip questions below are separate.
                  </p>
                  <video
                    key={frame.id}
                    src={frame.clip.video}
                    controls
                    preload="metadata"
                    aria-label="Sampled gameplay clip"
                  />
                </details>
              )}
              <details>
                <summary>Recording details</summary>
                <p>{frame.provenance.description}</p>
                {frame.clip && (
                  <p>
                    Sampled clip · game time{" "}
                    {frame.clip.samples[0].gameTime.toFixed(2)}–
                    {frame.clip.samples.at(-1)!.gameTime.toFixed(2)}s.
                    Presentation time is compressed; gaps remain.
                  </p>
                )}
                <pre>{JSON.stringify(frame.provenance, null, 2)}</pre>
              </details>
            </div>
            <div className="verify-labels">
              <div
                className={`verify-save-state ${dirty ? "is-dirty" : saved ? "is-saved" : "is-new"}`}
                role="status"
              >
                {busy
                  ? "Saving / opening…"
                  : dirty
                    ? `Unsaved answers${draftBackedUp ? " · draft backed up" : ""}`
                    : saved
                      ? `Saved · revision ${saved.revision}`
                      : "Not reviewed yet"}
              </div>
              <fieldset className="verify-form" disabled={busy}>
                <legend>Your answers for this image</legend>
                <h2>Visible minions</h2>
                <p>
                  {colors
                    ? "In this recording: blue is friendly, red is enemy."
                    : "Identify friendly and enemy minions from the image. Use Can't tell when unsure."}{" "}
                  Choose a count, including 0, or Can't tell.
                </p>
                <div
                  className={`verify-counts${colors ? " has-confirmed-colors" : ""}`}
                >
                  {countControl("ally", "Friendly minions")}
                  {countControl("enemy", "Enemy minions")}
                </div>
                <p className="verify-save-help">
                  0 means none visible. Can't tell means unreadable. Partly
                  hidden / unsure means you can see some minions but cannot give
                  an exact count; it is saved without a number.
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
                {!colors && (
                  <details>
                    <summary>Bar colors (optional)</summary>
                    <p>These are color notes, separate from the teams above.</p>
                    {(["ally", "enemy", "unassigned"] as const).map((team) => (
                      <label key={team}>
                        {team === "ally"
                          ? "Friendly"
                          : team === "enemy"
                            ? "Enemy"
                            : "Team unclear"}{" "}
                        bar color
                        <select
                          aria-label={`${team} display color`}
                          value={labels.minions[team].color}
                          onChange={(e) =>
                            edit({
                              minions: {
                                ...labels.minions,
                                [team]: {
                                  ...labels.minions[team],
                                  color: e.target
                                    .value as VerificationLabels["minions"][Team]["color"],
                                },
                              },
                            })
                          }
                        >
                          {["unknown", "blue", "red", "mixed", "other"].map(
                            (v) => (
                              <option key={v} value={v}>
                                {v === "unknown" ? "Not noted" : v}
                              </option>
                            ),
                          )}
                        </select>
                      </label>
                    ))}
                  </details>
                )}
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
                    {["unknown", "ambiguous", "visible", "absent"].map((v) => (
                      <option key={v} value={v}>
                        {words[v]}
                      </option>
                    ))}
                  </select>
                </label>
                {frame.clip && (
                  <details className="verify-temporal">
                    <summary>Optional clip questions · Vex ability use</summary>
                    <p>
                      Only answer these after watching the clip. Image-only
                      values stay in history; these questions need separate clip answers.
                    </p>
                    <label className="verify-checkbox">
                      <input
                        aria-label="I reviewed this clip"
                        type="checkbox"
                        checked={clipReviewed}
                        onChange={(e) => {
                          const watched = e.target.checked;
                          setClipReviewed(watched);
                          checkpoint(labels, watched);
                        }}
                      />
                      I reviewed this clip
                    </label>
                    {!clipReviewed && (
                      <p>
                        Clip not reviewed. Earlier raw values are preserved in your export.
                      </p>
                    )}
                    <div className="verify-abilities">
                      {(["Q", "W", "E", "R"] as const).map((k) => (
                        <label key={k}>
                          {k}
                          <select
                            disabled={!clipReviewed}
                            aria-label={`${k} ability use`}
                            value={
                              answered.current.includes(`abilities.${k}`)
                                ? labels.abilities[k]
                                : reviewedAbilityValue(bundle, frame.id, k)
                            }
                            onChange={(e) =>
                              edit(
                                {
                                  abilities: {
                                    ...labels.abilities,
                                    [k]: e.target
                                      .value as VerificationLabels["abilities"][typeof k],
                                  },
                                },
                                [`abilities.${k}`],
                              )
                            }
                          >
                            {[
                              "unknown",
                              "ambiguous",
                              "observed",
                              "not_observed",
                            ].map((v) => (
                              <option key={v} value={v}>
                                {words[v]}
                              </option>
                            ))}
                          </select>
                        </label>
                      ))}
                    </div>
                  </details>
                )}
                <label>
                  Notes (optional)
                  <textarea
                    aria-label="Review notes"
                    maxLength={2000}
                    value={labels.notes}
                    onChange={(e) => edit({ notes: e.target.value })}
                  />
                </label>
              </fieldset>
              <div className="verify-actions">
                {revealed === frame.id && !dirty ? (
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() =>
                      index < bundle.frames.length - 1
                        ? navigate(index + 1)
                        : exportReview()
                    }
                  >
                    {index < bundle.frames.length - 1
                      ? "Next frame"
                      : "Export review"}
                  </button>
                ) : (
                  <button
                    className="primary"
                    disabled={busy}
                    title="Save & compare: save your answers before revealing the original detection"
                    onClick={() => void save("compare")}
                  >
                    Check answers
                  </button>
                )}
                <button
                  className="secondary"
                  disabled={
                    busy ||
                    (index === bundle.frames.length - 1 &&
                      !dirty &&
                      Boolean(saved))
                  }
                  onClick={() => void save("next")}
                >
                  {index < bundle.frames.length - 1
                    ? "Save & Next"
                    : "Save & finish"}
                </button>
                {dirty && (
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() => {
                      put(draftKey(bundle, frame), null);
                      selectFrame(bundle, index);
                      setNotice(
                        "Unsaved edits discarded. Your saved answers are unchanged.",
                      );
                    }}
                  >
                    Discard changes
                  </button>
                )}
              </div>
              <p className="verify-save-help">
                {dirty
                  ? "Save before switching frames or reviews. Check answers saves here; Save & Next saves and moves on."
                  : "Answers stay on this computer through app updates. Export review creates a portable backup."}
              </p>
              {revealed === frame.id && !dirty && saved && (
                <div
                  ref={comparisonRef}
                  tabIndex={-1}
                  className="verify-comparison"
                  aria-label="Original detection comparison"
                >
                  <h2>Your answers and the bot's record</h2>
                  <p>
                    Your answers are saved. Differences are not a grade; the bot
                    can be wrong.
                  </p>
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
                              <td>{bot ?? "Not recorded"}</td>
                              <td>
                                {bot === undefined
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
                      Original record: frame {prediction.frameId}, same captured
                      image. No detector replay.
                    </p>
                  )}
                  {!prediction && (
                    <p>
                      This review does not include original bot counts. Missing
                      values are not zero.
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
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
