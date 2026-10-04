import { it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  annotate,
  unknownLabels,
  type VerificationBundle,
} from "../shared/verification";
import {
  savedFrameCount,
  firstUnsavedFrame,
  summarizeBatch,
  completionRequestSchema,
  batchStateSchema,
  annotationDigest,
} from "../shared/verification-batch";
const fixture = () =>
  JSON.parse(
    readFileSync("tests/fixtures/verification.json", "utf8"),
  ) as VerificationBundle;
it("counts unique saved frames and wraps to the next unreviewed frame without rewriting history", () => {
  let b = fixture();
  b = annotate(b, b.frames[1].id, unknownLabels());
  b = annotate(b, b.frames[1].id, { ...unknownLabels(), notes: "correction" });
  expect(savedFrameCount(b)).toBe(1);
  expect(firstUnsavedFrame(b, 0)).toBe(2);
  expect(firstUnsavedFrame(b, 9)).toBe(0);
  expect(
    summarizeBatch(b, { schema: 1, phase: "active", origin: "reviewer" }),
  ).toMatchObject({ status: "in_progress", saved: 1, remaining: 9 });
});
it("retains explicit local completion independent of delivery; never infers a Mac receipt", () => {
  let b = fixture();
  for (const f of b.frames) b = annotate(b, f.id, unknownLabels());
  expect(firstUnsavedFrame(b)).toBe(-1);
  const state = batchStateSchema.parse({
    schema: 1,
    phase: "completed",
    origin: "legacy",
    lockedAt: "2026-10-04T22:00:00.000Z",
  });
  expect(summarizeBatch(b, state).status).toBe("completed");
  expect(state.receipt).toBeUndefined();
  expect(state.request).toBeUndefined();
});
it("bounds completion payloads and rejects label/media uploads and mismatched acknowledgments", () => {
  const request = {
    schema: 1,
    completionId: randomUUID(),
    reviewId: "batch",
    packetId: "a".repeat(64),
    packetSha256: "b".repeat(64),
    reviewerId: randomUUID(),
    completedAt: "2026-10-04T22:00:00.000Z",
    frameCount: 10,
    annotationCount: 14,
    annotationsSha256: "c".repeat(64),
  };
  expect(completionRequestSchema.parse(request)).toEqual(request);
  expect(() =>
    completionRequestSchema.parse({ ...request, annotations: [] }),
  ).toThrow();
  expect(() =>
    completionRequestSchema.parse({ ...request, frames: [] }),
  ).toThrow();
  expect(() =>
    batchStateSchema.parse({
      schema: 1,
      phase: "completed",
      origin: "reviewer",
      lockedAt: request.completedAt,
      request,
      receipt: {
        schema: 1,
        completionId: randomUUID(),
        reviewId: request.reviewId,
        annotationsSha256: request.annotationsSha256,
        loggedAt: request.completedAt,
      },
    }),
  ).toThrow("Mac receipt");
});
it("binds the completion hash to all original label revisions", async () => {
  const b = annotate(fixture(), fixture().frames[0].id, unknownLabels());
  const original = await annotationDigest(b);
  b.annotations[0].labels.notes = "changed";
  expect(await annotationDigest(b)).not.toBe(original);
});
