import fixture from "../tests/fixtures/verification.json";
import { expect, test } from "vitest";
import { selectedRegionReview } from "./region-review";
import { savedFrameCount, firstUnsavedFrame } from "./verification-batch";
import { completedReviewZip } from "./verification-zip";
import {
  annotate,
  mergeReview,
  unknownLabels,
  verificationBundleSchema,
} from "./verification";
const source = verificationBundleSchema.parse(fixture);
const spec = () => ({
  id: "separate-region-review",
  title: "Selected regions",
  createdAt: "2026-10-05T12:20:00.000Z",
  frames: [
    {
      frame: source.frames[0].id,
      regionReview: {
        schema: 1,
        coverage: "partial_candidates",
        coordinateSpace: "normalized_original_image",
        imageSha256: source.frames[0].provenance.imageSha256,
        regions: [
          {
            id: "candidate-1",
            x: 0.2,
            y: 0.3,
            width: 0.1,
            height: 0.1,
            selectionReason: "count_disagreement",
          },
        ],
      },
    },
  ],
});
test("curation copies exact pixels and provenance, strips predictions/history and never alters source", () => {
  const before = JSON.stringify(source),
    b = selectedRegionReview(source, spec());
  expect(b.frames[0].image).toBe(source.frames[0].image);
  expect(b.frames[0].provenance).toEqual(source.frames[0].provenance);
  expect(b.frames[0].predictions).toBeUndefined();
  expect(b.frames[0].clip).toBeUndefined();
  expect(b.annotations).toEqual([]);
  expect(JSON.stringify(source)).toBe(before);
});
test("regional classifications and explicit skips preserve independent unknown counts and revision history", () => {
  let b = selectedRegionReview(source, spec());
  const labels = {
    ...unknownLabels(),
    regionAnswers: [
      { regionId: "candidate-1", classification: "skipped" as const },
    ],
  };
  b = annotate(b, b.frames[0].id, labels);
  b = annotate(b, b.frames[0].id, {
    ...labels,
    regionAnswers: [
      { regionId: "candidate-1", classification: "obscured_multiple_unsure" },
    ],
  });
  expect(b.annotations[0].labels.regionAnswers![0].classification).toBe(
    "skipped",
  );
  expect(b.annotations[1].labels.minions.ally.value).toBeNull();
  expect(b.annotations[1].labels.localization).toBeUndefined();
  expect(() =>
    annotate(b, b.frames[0].id, {
      ...labels,
      regionAnswers: [{ regionId: "another", classification: "not_minion" }],
    }),
  ).toThrow();
  expect(() => annotate(source, source.frames[0].id, labels)).toThrow(
    "require original",
  );
});
test("partial regional backups preserve answers but cannot be counted complete or exported as locked ZIP", () => {
  const s = spec();
  s.frames[0].regionReview.regions.push({
    ...s.frames[0].regionReview.regions[0],
    id: "candidate-2",
    x: 0.5,
  });
  let b = selectedRegionReview(source, s);
  b = annotate(b, b.frames[0].id, {
    ...unknownLabels(),
    regionAnswers: [
      { regionId: "candidate-1", classification: "enemy_minion" },
    ],
  });
  const restored = verificationBundleSchema.parse(
    JSON.parse(JSON.stringify(b)),
  );
  expect(restored.annotations[0].labels.regionAnswers).toEqual(
    b.annotations[0].labels.regionAnswers,
  );
  expect(savedFrameCount(restored)).toBe(0);
  expect(firstUnsavedFrame(restored)).toBe(0);
  expect(() =>
    completedReviewZip(restored, {
      schema: 1,
      phase: "completed",
      origin: "legacy",
      lockedAt: "2026-10-05T12:20:00.000Z",
    }),
  ).toThrow("completed, locked");
  b = annotate(b, b.frames[0].id, {
    ...b.annotations[0].labels,
    regionAnswers: [
      ...b.annotations[0].labels.regionAnswers!,
      { regionId: "candidate-2", classification: "skipped" },
    ],
  });
  expect(savedFrameCount(b)).toBe(1);
  expect(firstUnsavedFrame(b)).toBe(-1);
  expect(b.annotations[0].labels.regionAnswers).toHaveLength(1);
});
test("invalid geometry, duplicate regions, wrong image and changed import selection fail closed", () => {
  for (const mutation of [
    (s: ReturnType<typeof spec>) => {
      s.frames[0].regionReview.regions[0].x = 0.95;
    },
    (s: ReturnType<typeof spec>) => {
      s.frames[0].regionReview.regions.push(
        s.frames[0].regionReview.regions[0],
      );
    },
    (s: ReturnType<typeof spec>) => {
      s.frames[0].regionReview.imageSha256 = "f".repeat(64);
    },
  ]) {
    const s = spec();
    mutation(s);
    expect(() => selectedRegionReview(source, s)).toThrow();
  }
  const b = selectedRegionReview(source, spec()),
    changed = structuredClone(b);
  changed.frames[0].regionReview!.regions[0].x += 0.01;
  expect(() => mergeReview(b, changed)).toThrow("different source frames");
});
