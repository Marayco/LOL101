/** Offline media and annotations only. No connection to the game or training. */
import {
  mergeReview,
  restoreReviewMedia,
  verificationBundleSchema,
  type VerificationBundle,
} from "./verification";
async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("101-verification", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("reviews");
    r.onerror = () => reject(r.error);
    r.onsuccess = () => resolve(r.result);
  });
}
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
export async function storeVerification(
  value: VerificationBundle,
  makeCurrent = true,
): Promise<VerificationBundle> {
  return commitVerification(value, makeCurrent, false);
}

async function commitVerification(
  value: VerificationBundle,
  makeCurrent: boolean,
  arrival: boolean,
) {
  const db = await database();
  try {
    return await new Promise<VerificationBundle>((resolve, reject) => {
      const tx = db.transaction("reviews", "readwrite"),
        store = tx.objectStore("reviews");
      let result = value;
      const current = store.get("current"),
        archived = store.get(`review:${value.id}`);
      archived.onsuccess = () => {
        try {
          const existing = [
            archived.result,
            current.result?.id === value.id ? current.result : undefined,
          ].filter(Boolean);
          for (const saved of existing) {
            const intact = arrival
              ? restoreReviewMedia(saved, value)
              : verificationBundleSchema.parse(saved);
            result = mergeReview(intact, result);
          }
          // Arrival may repair bytes, but may not change the active review or its labels.
          if (makeCurrent || current.result?.id === value.id)
            store.put(result, "current");
          store.put(result, `review:${value.id}`);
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

export async function listVerifications(): Promise<string[]> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const r = db.transaction("reviews").objectStore("reviews").getAllKeys();
      r.onsuccess = () =>
        resolve(
          r.result
            .filter(
              (k): k is string =>
                typeof k === "string" && k.startsWith("review:"),
            )
            .map((k) => k.slice(7)),
        );
      r.onerror = () => reject(r.error);
    });
  } finally {
    db.close();
  }
}

/** Atomic receipt/recovery: reconnects cannot overwrite concurrent or legacy human history. */
export async function receiveVerification(value: VerificationBundle) {
  if (value.annotations.length)
    throw new Error("Inbox reviews must contain no human answers.");
  return commitVerification(value, false, true);
}
