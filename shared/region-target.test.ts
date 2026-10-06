import { expect, test } from "vitest";
import { regionTarget } from "./region-target";
import { regionReviewSchema } from "./verification";
test("target presentation retains original arrow endpoint and immutable schema", () => {
  const review = regionReviewSchema.parse({
    schema: 1,
    coverage: "partial_candidates",
    coordinateSpace: "normalized_original_image",
    imageSha256: "a".repeat(64),
    regions: [
      {
        id: "candidate-1",
        x: 0.2,
        y: 0.3,
        width: 0.1,
        height: 0.1,
        selectionReason: "unresolved_candidate",
      },
      {
        id: "candidate-2",
        x: 0.5,
        y: 0.02,
        width: 0.1,
        height: 0.1,
        selectionReason: "count_disagreement",
      },
    ],
  });
  const before = JSON.stringify(review);
  expect(regionTarget(review.regions[0])).toEqual({
    x: 0.25,
    y: 0.3,
    startY: 0.26,
  });
  expect(regionTarget(review.regions[1]).x).toBe(0.55);
  expect(regionTarget(review.regions[1]).y).toBeCloseTo(0.12);
  expect(JSON.stringify(review)).toBe(before);
  expect(regionReviewSchema.parse(JSON.parse(before))).toEqual(review);
});
