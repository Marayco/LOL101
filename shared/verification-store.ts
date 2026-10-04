/** Offline media and annotations only. No connection to the game or training. */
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
export async function storeVerification(value: { id: string }): Promise<void> {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("reviews", "readwrite");
      tx.objectStore("reviews").put(value, "current");
      tx.objectStore("reviews").put(value, `review:${value.id}`);
      tx.oncomplete = () => resolve();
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
