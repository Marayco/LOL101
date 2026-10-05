/** Explicitly queued locked ZIPs; original reviews/lifecycles are never written here. */
import { z } from "zod";
import {
  openVerificationDatabase,
  readVerification,
  readBatchState,
} from "./verification-store";
import { verificationBundleSchema, verifyMedia } from "./verification";
import {
  annotationDigest,
  completionRequestSchema,
} from "./verification-batch";
import { completedReviewZip, COMPLETED_ZIP_LIMIT } from "./verification-zip";
import { datasetReceiptSchema } from "./completed-dataset";
const entrySchema = z
  .object({
    phase: z.enum(["pending", "sent", "accepted"]),
    request: completionRequestSchema,
    zipSha256: z.string().regex(/^[a-f0-9]{64}$/),
    bytes: z.number().int().min(1).max(COMPLETED_ZIP_LIMIT),
    zip: z.instanceof(Uint8Array).optional(),
    receipt: datasetReceiptSchema.optional(),
    attempts: z.number().int().min(0).max(5),
    nextAt: z.number().int().nonnegative(),
    failed: z.boolean(),
  })
  .strict()
  .superRefine((e, ctx) => {
    const r = e.receipt,
      q = e.request;
    if (
      e.phase === "accepted"
        ? !r ||
          r.completionId !== q.completionId ||
          r.reviewId !== q.reviewId ||
          r.packetId !== q.packetId ||
          r.reviewerId !== q.reviewerId ||
          r.annotationsSha256 !== q.annotationsSha256 ||
          r.zipSha256 !== e.zipSha256 ||
          r.bytes !== e.bytes ||
          r.frameCount !== q.frameCount ||
          r.annotationCount !== q.annotationCount
        : !e.zip || e.zip.length !== e.bytes
    )
      ctx.addIssue({
        code: "custom",
        message: "Sync journal does not match its exact dataset",
      });
  });
export type DatasetSyncState = z.infer<typeof entrySchema>;
const digest = async (bytes: Uint8Array) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)),
    ),
    (v) => v.toString(16).padStart(2, "0"),
  ).join("");
function same(a: DatasetSyncState, b: DatasetSyncState) {
  return (
    JSON.stringify(a.request) === JSON.stringify(b.request) &&
    a.zipSha256 === b.zipSha256 &&
    a.bytes === b.bytes
  );
}
export async function readDatasetSync(
  id: string,
): Promise<DatasetSyncState | undefined> {
  const db = await openVerificationDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const r = db
        .transaction("reviews")
        .objectStore("reviews")
        .get(`dataset:${id}`);
      r.onsuccess = () => {
        try {
          resolve(r.result ? entrySchema.parse(r.result) : undefined);
        } catch (e) {
          reject(e);
        }
      };
      r.onerror = () => reject(r.error);
    });
  } finally {
    db.close();
  }
}
export async function listDatasetSync(): Promise<DatasetSyncState[]> {
  const db = await openVerificationDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const r = db
        .transaction("reviews")
        .objectStore("reviews")
        .getAll(IDBKeyRange.bound("dataset:", "dataset:\uffff"), 1025);
      r.onsuccess = () => {
        try {
          if (r.result.length > 1024)
            throw Error("Sync inventory exceeds its bound");
          resolve(r.result.map((v) => entrySchema.parse(v)));
        } catch (e) {
          reject(e);
        }
      };
      r.onerror = () => reject(r.error);
    });
  } finally {
    db.close();
  }
}
/** All updates compare the immutable transfer identity and preserve accepted state. */
async function update(
  entry: DatasetSyncState,
  change: (e: DatasetSyncState) => DatasetSyncState,
) {
  const db = await openVerificationDatabase();
  try {
    return await new Promise<DatasetSyncState>((resolve, reject) => {
      const tx = db.transaction("reviews", "readwrite"),
        s = tx.objectStore("reviews"),
        r = s.get(`dataset:${entry.request.reviewId}`);
      let next: DatasetSyncState;
      r.onsuccess = () => {
        try {
          const current = entrySchema.parse(r.result);
          if (!same(current, entry)) throw Error("Sync identity changed");
          next =
            current.phase === "accepted"
              ? current
              : entrySchema.parse(change(current));
          s.put(next, `dataset:${entry.request.reviewId}`);
        } catch (e) {
          tx.abort();
          reject(e);
        }
      };
      tx.oncomplete = () => resolve(next);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
export async function queueCompletedDataset(id: string) {
  const bundle = await verifyMedia(
      verificationBundleSchema.parse(await readVerification(id)),
    ),
    state = await readBatchState(id);
  if (
    state?.phase !== "completed" ||
    state.origin !== "reviewer" ||
    !state.request ||
    state.request.reviewId !== bundle.id ||
    state.packet?.packetId !== state.request.packetId ||
    state.packet.sha256 !== state.request.packetSha256 ||
    state.request.annotationsSha256 !== (await annotationDigest(bundle))
  )
    throw Error(
      "Sync requires an explicitly completed Mac batch. Your backup and answers remain unchanged.",
    );
  // Receipt arrival must not change a retry's archive bytes. Transfer acceptance
  // is separate; the original Windows lifecycle/receipt remains untouched.
  const zip = completedReviewZip(bundle, { ...state, receipt: undefined });
  const entry: DatasetSyncState = {
    phase: "pending",
    request: state.request,
    zipSha256: await digest(zip),
    bytes: zip.length,
    zip,
    attempts: 0,
    nextAt: 0,
    failed: false,
  };
  const db = await openVerificationDatabase();
  try {
    return await new Promise<DatasetSyncState>((resolve, reject) => {
      const tx = db.transaction("reviews", "readwrite"),
        store = tx.objectStore("reviews");
      const r = store.getAll(
        IDBKeyRange.bound("dataset:", "dataset:\uffff"),
        1025,
      );
      let next = entry;
      r.onsuccess = () => {
        try {
          const entries = r.result.map((v) => entrySchema.parse(v)),
            existing = entries.find((e) => e.request.reviewId === id);
          if (existing) {
            if (!same(existing, entry))
              throw Error("Locked sync identity changed");
            next = existing;
            return;
          }
          const pending = entries.filter((e) => e.phase !== "accepted");
          if (
            entries.length >= 1024 ||
            pending.length >= 8 ||
            pending.reduce((n, e) => n + e.bytes, 0) + zip.length >
              64 * 1024 * 1024
          )
            throw Error(
              "Sync storage is full. Export the completed ZIP; original answers remain on this PC.",
            );
          store.put(entry, `dataset:${id}`);
        } catch (e) {
          tx.abort();
          reject(e);
        }
      };
      tx.oncomplete = () => resolve(next);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
export async function retryDatasetSync(id: string) {
  const e = await readDatasetSync(id);
  if (!e) throw Error("Queue this completed batch first");
  return update(e, (current) => ({
    ...current,
    phase: "pending",
    attempts: 0,
    nextAt: 0,
    failed: false,
  }));
}
export async function sendDatasetSync(
  id: string,
  signal: AbortSignal,
  onState?: (e: DatasetSyncState) => void,
) {
  const e = await readDatasetSync(id);
  if (!e || e.phase === "accepted" || e.attempts >= 5 || e.nextAt > Date.now())
    return e;
  let claimed = false;
  const sending = await update(e, (current) => {
    if (current.nextAt > Date.now() || current.attempts >= 5) return current;
    claimed = true;
    return {
      ...current,
      phase: "sent",
      attempts: current.attempts + 1,
      nextAt: Date.now() + 45000,
      failed: false,
    };
  });
  if (!claimed) return sending;
  try {
    onState?.(sending);
  } catch {}
  try {
    if (
      !sending.zip ||
      sending.zip.length !== sending.bytes ||
      (await digest(sending.zip)) !== sending.zipSha256
    )
      throw Error("Local ZIP checksum failed");
    let binary = "";
    for (let at = 0; at < sending.zip.length; at += 32768)
      binary += String.fromCharCode(...sending.zip.subarray(at, at + 32768));
    const response = await fetch("/api/verify/datasets", {
      method: "POST",
      headers: {
        "x-101-client": "protocol-v1",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        schema: 1,
        zipSha256: sending.zipSha256,
        zipBase64: btoa(binary),
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(35000)]),
    });
    if (!response.ok) throw Error("Mac acceptance unavailable");
    const receipt = datasetReceiptSchema.parse(await response.json()),
      request = sending.request;
    if (
      receipt.completionId !== request.completionId ||
      receipt.reviewId !== id ||
      receipt.packetId !== request.packetId ||
      receipt.reviewerId !== request.reviewerId ||
      receipt.annotationsSha256 !== request.annotationsSha256 ||
      receipt.zipSha256 !== sending.zipSha256 ||
      receipt.bytes !== sending.bytes ||
      receipt.frameCount !== request.frameCount ||
      receipt.annotationCount !== request.annotationCount
    )
      throw Error("Mac acceptance mismatch");
    return await update(sending, (current) => ({
      ...current,
      phase: "accepted",
      zip: undefined,
      receipt,
      nextAt: 0,
      failed: false,
    }));
  } catch {
    return await update(sending, (current) => ({
      ...current,
      phase: "pending",
      failed: true,
      nextAt: Date.now() + Math.min(60000, 2000 * 2 ** current.attempts),
    }));
  }
}
export function datasetSyncMessage(e?: DatasetSyncState) {
  if (!e)
    return "Answers are saved on this PC. Sync sends a copy to the paired Mac.";
  if (e.phase === "accepted")
    return "Accepted on Mac · answers, original stills and provenance stored. No training started.";
  if (e.phase === "sent")
    return "Sent · waiting for Mac acceptance. A retry safely checks the same dataset.";
  return e.failed
    ? "Pending · Mac acceptance unavailable. ZIP retained on this PC; retries are safe."
    : "Pending · completed ZIP queued on this PC.";
}
