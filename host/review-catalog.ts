/** Add archive-proven acceptance without changing immutable source packets. */
import { readdir } from "node:fs/promises";
import type { ReviewInbox } from "./review-inbox";
import type { CompletedDatasets } from "./completed-datasets";
import {
  reviewAcceptanceSchema,
  type ReviewAcceptance,
} from "../shared/review-inbox";
const caches = new WeakMap<
  CompletedDatasets,
  Map<string, { fingerprint: string; accepted: ReviewAcceptance }>
>();
export async function reviewCatalog(
  inbox: ReviewInbox,
  datasets: CompletedDatasets,
) {
  const rows = await inbox.list();
  for (const row of rows) delete row.accepted; // Disk catalog metadata is not acceptance proof.
  const cache = caches.get(datasets) ?? new Map();
  caches.set(datasets, cache);
  let entries;
  try {
    entries = await readdir(datasets.root, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return rows;
    throw e;
  }
  if (entries.length > 1024)
    throw Error("Accepted review inventory limit exceeded");
  for (const entry of entries) {
    if (
      !entry.isDirectory() ||
      !/^[a-f0-9]{64}\.[a-fA-F0-9-]{36}$/.test(entry.name)
    )
      continue;
    const row = rows.find((r) => entry.name.startsWith(r.packetId + "."));
    if (!row) continue;
    try {
      const fingerprint = await datasets.proofFingerprint(entry.name),
        previous = cache.get(entry.name);
      if (
        previous?.fingerprint === fingerprint &&
        previous.accepted.packetSha256 === row.sha256
      ) {
        if (
          !row.accepted ||
          previous.accepted.acceptedAt > row.accepted.acceptedAt
        )
          row.accepted = previous.accepted;
        continue;
      }
      const { receipt, bundle } = await datasets.inspect(entry.name);
      if (
        receipt.reviewId !== row.reviewId ||
        receipt.packetId !== row.packetId ||
        receipt.frameCount !== row.frameCount ||
        bundle.id !== row.reviewId
      )
        continue;
      const accepted = reviewAcceptanceSchema.parse({
        packetId: row.packetId,
        packetSha256: row.sha256,
        completionId: receipt.completionId,
        archiveSha256: receipt.zipSha256,
        acceptedAt: receipt.acceptedAt,
        frameCount: receipt.frameCount,
        annotationCount: receipt.annotationCount,
      });
      cache.set(entry.name, { fingerprint, accepted });
      if (!row.accepted || accepted.acceptedAt > row.accepted.acceptedAt)
        row.accepted = accepted;
    } catch {
      /* Receipt-only, corrupt or changed-source evidence cannot complete a card. */
    }
  }
  return rows;
}
