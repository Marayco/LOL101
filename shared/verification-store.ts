/** Offline media, immutable completion logs and annotations. No game or training operation. */
import {
  mergeReview,
  restoreReviewMedia,
  verificationBundleSchema,
  type VerificationBundle,
} from "./verification";
import {
  annotationDigest,
  batchStateSchema,
  completionReceiptSchema,
  completionRequestSchema,
  matchesReceipt,
  savedFrameCount,
  summarizeBatch,
  type BatchState,
  type BatchSummary,
  type CompletionRequest,
} from "./verification-batch";
import { reviewAcceptanceSchema, type ReviewAcceptance } from "./review-inbox";
async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("101-verification", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("reviews");
    r.onerror = () => reject(r.error);
    r.onsuccess = () => resolve(r.result);
  });
}
export { database as openVerificationDatabase };
export async function readVerification(id?: string): Promise<unknown> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const r = db
        .transaction("reviews")
        .objectStore("reviews")
        .get(id ? `review:${id}` : "current");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  } finally {
    db.close();
  }
}
export async function readBatchState(
  id: string,
): Promise<BatchState | undefined> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const r = db
        .transaction("reviews")
        .objectStore("reviews")
        .get(`batch:${id}`);
      r.onsuccess = () => {
        try {
          resolve(r.result ? batchStateSchema.parse(r.result) : undefined);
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
function initialState(existing: VerificationBundle | undefined): BatchState {
  return existing && savedFrameCount(existing) === existing.frames.length
    ? {
        schema: 1,
        phase: "completed",
        origin: "legacy",
        lockedAt: new Date().toISOString(),
      }
    : { schema: 1, phase: "active", origin: "reviewer" };
}
export async function storeVerification(
  value: VerificationBundle,
  makeCurrent = true,
  finish?: { request?: CompletionRequest },
) {
  return commitVerification(value, makeCurrent, false, undefined, finish);
}
async function commitVerification(
  value: VerificationBundle,
  makeCurrent: boolean,
  arrival: boolean,
  packet?: BatchState["packet"],
  finish?: { request?: CompletionRequest },
): Promise<VerificationBundle> {
  if (
    finish?.request &&
    finish.request.annotationsSha256 !== (await annotationDigest(value))
  )
    throw Error("Completion digest does not match saved answers");
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("reviews", "readwrite"),
        store = tx.objectStore("reviews");
      let result = value;
      const current = store.get("current"),
        archived = store.get(`review:${value.id}`),
        accepted = store.get(`accepted:${value.id}`),
        lifecycle = store.get(`batch:${value.id}`);
      lifecycle.onsuccess = () => {
        try {
          const existing = [
            archived.result,
            current.result?.id === value.id ? current.result : undefined,
          ].filter(Boolean);

          const storedState = lifecycle.result
            ? batchStateSchema.parse(lifecycle.result)
            : undefined;
          if (accepted.result && !arrival) {
            const proof = reviewAcceptanceSchema.parse(accepted.result);
            if (
              proof.packetId === storedState?.packet?.packetId &&
              proof.packetSha256 === storedState.packet.sha256 &&
              (finish ||
                value.annotations.some(
                  (a) =>
                    !existing.some((b) =>
                      b.annotations.some(
                        (saved: VerificationBundle["annotations"][number]) =>
                          JSON.stringify(saved) === JSON.stringify(a),
                      ),
                    ),
                ))
            )
              throw Error(
                "Completed on phone/Mac. Local answers and drafts are preserved.",
              );
          }
          if (
            storedState?.phase === "completed" &&
            !arrival &&
            value.annotations.some(
              (a) =>
                !existing.some((b) =>
                  b.annotations.some(
                    (saved: VerificationBundle["annotations"][number]) =>
                      JSON.stringify(saved) === JSON.stringify(a),
                  ),
                ),
            )
          )
            throw Error(
              "This batch is completed and locked. Its saved answers cannot be changed.",
            );
          let previous: VerificationBundle | undefined;
          for (const saved of existing) {
            const intact = arrival
              ? restoreReviewMedia(saved, value)
              : verificationBundleSchema.parse(saved);
            previous = previous ? mergeReview(previous, intact) : intact;
            result = mergeReview(intact, result);
          }
          const state = lifecycle.result
            ? batchStateSchema.parse(lifecycle.result)
            : initialState(
                previous ??
                  (savedFrameCount(value) === value.frames.length
                    ? value
                    : undefined),
              );
          if (
            state.phase === "completed" &&
            previous &&
            JSON.stringify(previous.annotations) !==
              JSON.stringify(result.annotations)
          )
            throw Error(
              "This batch is completed and locked. Its saved answers cannot be changed.",
            );
          if (packet) {
            if (
              state.packet &&
              JSON.stringify(state.packet) !== JSON.stringify(packet)
            )
              throw Error("Batch source packet changed");
            state.packet = packet;
          }
          if (finish) {
            if (state.phase === "completed")
              throw Error("This batch is already completed and locked.");
            if (savedFrameCount(result) !== result.frames.length)
              throw Error("Save every frame before completing this batch.");
            if (
              JSON.stringify(result.annotations) !==
              JSON.stringify(value.annotations)
            )
              throw Error(
                "Answers changed in another window. Reopen the batch before completing it.",
              );
            state.phase = "completed";
            state.origin = "reviewer";
            state.lockedAt = new Date().toISOString();
            if (finish.request) {
              const request = completionRequestSchema.parse(finish.request);
              if (
                request.reviewId !== value.id ||
                request.frameCount !== value.frames.length ||
                request.annotationCount !== value.annotations.length ||
                request.packetId !== state.packet?.packetId ||
                request.packetSha256 !== state.packet.sha256
              )
                throw Error("Completion does not match this batch");
              state.request = request;
            }
          }
          if (makeCurrent || current.result?.id === value.id)
            store.put(result, "current");
          store.put(result, `review:${value.id}`);
          store.put(batchStateSchema.parse(state), `batch:${value.id}`);
        } catch (e) {
          tx.abort();
          reject(e);
        }
      };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
/** Migrate old current-only profiles additively; never invent completion/submission times. */
export async function listBatches(): Promise<BatchSummary[]> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("reviews", "readwrite"),
        store = tx.objectStore("reviews"),
        request = store.getAll(),
        keys = store.getAllKeys();
      let rows: BatchSummary[] = [];
      keys.onsuccess = () => {
        try {
          const records = new Map(
            keys.result.map((key, i) => [key, request.result[i]]),
          );
          const bundles = new Map<string, VerificationBundle>();
          for (const [key, raw] of records)
            if (key === "current" || String(key).startsWith("review:")) {
              const b = verificationBundleSchema.parse(raw);
              const existing = bundles.get(b.id);
              bundles.set(b.id, existing ? mergeReview(existing, b) : b);
            }
          for (const b of bundles.values()) {
            const raw = records.get(`batch:${b.id}`);
            const state = raw ? batchStateSchema.parse(raw) : initialState(b);
            if (!raw) store.put(state, `batch:${b.id}`);
            // Archive an old current-only profile without changing its original current value.
            if (!records.has(`review:${b.id}`)) store.put(b, `review:${b.id}`);
            const row = summarizeBatch(b, state);
            const accepted = records.get(`accepted:${b.id}`);
            if (accepted && state.phase !== "completed") {
              const parsed = reviewAcceptanceSchema.parse(accepted);
              if (
                parsed.packetId === state.packet?.packetId &&
                parsed.packetSha256 === state.packet.sha256 &&
                parsed.frameCount === b.frames.length
              ) {
                row.acceptedElsewhere = parsed;
                row.status = "completed";
              }
            }
            rows.push(row);
          }
        } catch (e) {
          tx.abort();
          reject(e);
        }
      };
      tx.oncomplete = () => resolve(rows);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
export async function listVerifications() {
  return (await listBatches()).map((b) => b.id);
}
/** Separate external status: never imports answers or overwrites local lifecycle/drafts. */
export async function recordAcceptedReview(
  id: string,
  value: ReviewAcceptance,
) {
  const accepted = reviewAcceptanceSchema.parse(value),
    db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("reviews", "readwrite"),
        store = tx.objectStore("reviews");
      const bundle = store.get(`review:${id}`),
        lifecycle = store.get(`batch:${id}`);
      lifecycle.onsuccess = () => {
        try {
          const b = verificationBundleSchema.parse(bundle.result),
            state = batchStateSchema.parse(lifecycle.result);
          if (
            b.id !== id ||
            accepted.packetId !== state.packet?.packetId ||
            accepted.packetSha256 !== state.packet.sha256 ||
            accepted.frameCount !== b.frames.length
          )
            throw Error("Accepted review does not match this source packet");
          store.put(accepted, `accepted:${id}`);
        } catch (e) {
          tx.abort();
          reject(e);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
export async function receiveVerification(
  value: VerificationBundle,
  packet?: BatchState["packet"],
) {
  if (value.annotations.length)
    throw Error("Inbox reviews must contain no human answers.");
  return commitVerification(value, false, true, packet);
}
export async function recordCompletionReceipt(id: string, value: unknown) {
  const receipt = completionReceiptSchema.parse(value);
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("reviews", "readwrite"),
        store = tx.objectStore("reviews"),
        r = store.get(`batch:${id}`);
      r.onsuccess = () => {
        try {
          const state = batchStateSchema.parse(r.result);
          if (!state.request || !matchesReceipt(state.request, receipt))
            throw Error("Mac confirmation does not match this completion");
          if (
            state.receipt &&
            JSON.stringify(state.receipt) !== JSON.stringify(receipt)
          )
            throw Error("Mac confirmation changed");
          state.receipt = receipt;
          store.put(state, `batch:${id}`);
        } catch (e) {
          tx.abort();
          reject(e);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
