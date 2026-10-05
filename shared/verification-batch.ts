/** Batch lifecycle is separate from untouched schema-1 evidence and label history. */
import { z } from "zod";
import type { ReviewAcceptance } from "./review-inbox";
import {
  latestAnnotation,
  frameAnswerComplete,
  type VerificationBundle,
} from "./verification";
const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const completionRequestSchema = z
  .object({
    schema: z.literal(1),
    completionId: z.string().uuid(),
    reviewId: z.string().min(1).max(100),
    packetId: sha,
    packetSha256: sha,
    reviewerId: z.string().uuid(),
    completedAt: z.string().datetime(),
    frameCount: z.number().int().min(1).max(100),
    annotationCount: z.number().int().min(1).max(10000),
    annotationsSha256: sha,
  })
  .strict();
export type CompletionRequest = z.infer<typeof completionRequestSchema>;
export const completionReceiptSchema = z
  .object({
    schema: z.literal(1),
    completionId: z.string().uuid(),
    reviewId: z.string().min(1).max(100),
    annotationsSha256: sha,
    loggedAt: z.string().datetime(),
  })
  .strict();
export type CompletionReceipt = z.infer<typeof completionReceiptSchema>;
export const batchStateSchema = z
  .object({
    schema: z.literal(1),
    phase: z.enum(["active", "completed"]),
    origin: z.enum(["reviewer", "legacy"]),
    packet: z.object({ packetId: sha, sha256: sha }).optional(),
    lockedAt: z.string().datetime().optional(),
    request: completionRequestSchema.optional(),
    receipt: completionReceiptSchema.optional(),
  })
  .strict()
  .superRefine((state, ctx) => {
    if (state.phase === "completed" && !state.lockedAt)
      ctx.addIssue({
        code: "custom",
        message: "Completed batch requires a local lock time",
      });
    if (
      (state.request || state.receipt) &&
      (state.phase !== "completed" || state.origin !== "reviewer")
    )
      ctx.addIssue({
        code: "custom",
        message: "Only an explicitly completed batch can have a delivery log",
      });
    if (
      state.receipt &&
      (!state.request || !matchesReceipt(state.request, state.receipt))
    )
      ctx.addIssue({
        code: "custom",
        message: "Mac receipt does not match local completion",
      });
  });
export type BatchState = z.infer<typeof batchStateSchema>;
export type BatchSummary = {
  acceptedElsewhere?: ReviewAcceptance;
  id: string;
  title: string;
  total: number;
  saved: number;
  remaining: number;
  status: "new" | "in_progress" | "ready" | "completed";
  state: BatchState;
  lastSavedAt?: string;
};
export function matchesReceipt(
  request: CompletionRequest,
  receipt: CompletionReceipt,
) {
  return (
    request.completionId === receipt.completionId &&
    request.reviewId === receipt.reviewId &&
    request.annotationsSha256 === receipt.annotationsSha256
  );
}
export function savedFrameCount(b: VerificationBundle) {
  return b.frames.filter((f) =>
    frameAnswerComplete(f, latestAnnotation(b, f.id)?.labels),
  ).length;
}
export function firstUnsavedFrame(b: VerificationBundle, after = -1) {
  for (let n = 1; n <= b.frames.length; n++) {
    const i = (after + n) % b.frames.length;
    if (
      !frameAnswerComplete(
        b.frames[i],
        latestAnnotation(b, b.frames[i].id)?.labels,
      )
    )
      return i;
  }
  return -1;
}
export function summarizeBatch(
  b: VerificationBundle,
  state: BatchState,
): BatchSummary {
  const saved = savedFrameCount(b);
  return {
    id: b.id,
    title: b.batch?.title ?? b.id,
    total: b.frames.length,
    saved,
    remaining: b.frames.length - saved,
    state,
    status:
      state.phase === "completed"
        ? "completed"
        : saved === 0
          ? "new"
          : saved === b.frames.length
            ? "ready"
            : "in_progress",
    lastSavedAt: b.annotations
      .map((a) => a.savedAt)
      .sort()
      .at(-1),
  };
}
export async function annotationDigest(b: VerificationBundle) {
  const bytes = new TextEncoder().encode(JSON.stringify(b.annotations));
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (v) => v.toString(16).padStart(2, "0"),
  ).join("");
}
