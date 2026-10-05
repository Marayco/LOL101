import { z } from "zod";
export const reviewAcceptanceSchema = z
  .object({
    packetId: z.string().regex(/^[a-f0-9]{64}$/),
    packetSha256: z.string().regex(/^[a-f0-9]{64}$/),
    completionId: z.string().uuid(),
    archiveSha256: z.string().regex(/^[a-f0-9]{64}$/),
    acceptedAt: z.string().datetime(),
    frameCount: z.number().int().min(1).max(100),
    annotationCount: z.number().int().min(1).max(10000),
  })
  .strict();
export type ReviewAcceptance = z.infer<typeof reviewAcceptanceSchema>;
export const REVIEW_PACKET_LIMIT = 25_000_000;
export const reviewPacketSummarySchema = z.object({
  packetId: z.string().regex(/^[a-f0-9]{64}$/),
  reviewId: z.string().min(1).max(100),
  title: z.string().min(1).max(120),
  createdAt: z.string().datetime(),
  frameCount: z.number().int().min(1).max(100),
  bytes: z.number().int().min(1).max(REVIEW_PACKET_LIMIT),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  accepted: reviewAcceptanceSchema.optional(),
});
export const reviewInboxSchema = z.object({
  state: z.enum(["connected", "offline", "unpaired"]),
  reviews: z.array(reviewPacketSummarySchema).max(64),
});
export type ReviewPacketSummary = z.infer<typeof reviewPacketSummarySchema>;
export async function readReviewResponse(
  response: Response,
  expectedSha256: string,
  expectedBytes?: number,
) {
  if (!response.body) throw Error("Review media unavailable");
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > REVIEW_PACKET_LIMIT) {
        await reader.cancel();
        throw Error("Review exceeds 25 MB");
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (expectedBytes !== undefined && size !== expectedBytes)
    throw Error("Incomplete review packet; it will be retried");
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  const sha = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  if (sha !== expectedSha256) throw Error("Review packet checksum changed");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
