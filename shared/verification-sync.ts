import {
  readVerification,
  receiveVerification,
  readBatchState,
  recordAcceptedReview,
} from "./verification-store";
import { verificationBundleSchema, verifyMedia } from "./verification";
import { readReviewResponse, type ReviewPacketSummary } from "./review-inbox";

export type InboxRow = {
  id: string;
  title: string;
  date: string;
  total: number;
  reviewed: number;
};

/** One bounded pass. Rotate retries so broken packets cannot starve later reviews. */
export async function receiveInboxReviews(
  items: ReviewPacketSummary[],
  state: { cursor: number; verified: Set<string> },
  signal: AbortSignal,
) {
  const rows: InboxRow[] = [];
  let attempts = 0,
    unavailable = 0;
  const start = state.cursor % Math.max(1, items.length);
  for (let n = 0; n < items.length; n++) {
    signal.throwIfAborted();
    const index = (start + n) % items.length,
      item = items[index];
    try {
      const raw = await readVerification(item.reviewId);
      let saved;
      try {
        if (raw) {
          saved = verificationBundleSchema.parse(raw);
          if (!state.verified.has(item.reviewId)) await verifyMedia(saved);
          state.verified.add(item.reviewId);
        }
      } catch {
        saved = undefined;
        state.verified.delete(item.reviewId);
      }

      if (saved) {
        const lifecycle = await readBatchState(item.reviewId);
        if (
          lifecycle?.packet &&
          (lifecycle.packet.packetId !== item.packetId ||
            lifecycle.packet.sha256 !== item.sha256)
        )
          throw Error("Delivered batch source changed");
        // Bind legacy/imported evidence only after validating the original server packet.
        if (!lifecycle?.packet) saved = undefined;
      }
      if (!saved) {
        if (attempts >= 3) continue;
        attempts++;
        state.cursor = index + 1;
        const packet = await fetch(`/api/verify/reviews/${item.packetId}`, {
          headers: { "x-101-client": "protocol-v1" },
          signal: AbortSignal.any([signal, AbortSignal.timeout(35000)]),
        });
        if (!packet.ok) throw new Error("Review media unavailable");
        const next = await verifyMedia(
          verificationBundleSchema.parse(
            await readReviewResponse(packet, item.sha256, item.bytes),
          ),
        );
        if (
          next.id !== item.reviewId ||
          next.frames.length !== item.frameCount ||
          next.annotations.length
        )
          throw new Error("Invalid inbox review");
        signal.throwIfAborted();
        saved = await receiveVerification(next, {
          packetId: item.packetId,
          sha256: item.sha256,
        });
        state.verified.add(item.reviewId);
      }
      if (item.accepted) {
        if (
          item.accepted.packetId !== item.packetId ||
          item.accepted.packetSha256 !== item.sha256 ||
          item.accepted.frameCount !== item.frameCount
        )
          throw Error("Accepted review source changed");
        await recordAcceptedReview(item.reviewId, item.accepted);
      }
      rows.push({
        id: saved.id,
        title: item.title,
        date: item.createdAt,
        total: saved.frames.length,
        reviewed: new Set(saved.annotations.map((a) => a.frame)).size,
      });
    } catch {
      signal.throwIfAborted();
      unavailable++;
    }
  }
  return { rows, unavailable };
}
