/** Create a separate prompt batch from exact retained evidence, without human answers. */
import { z } from "zod";
import {
  regionReviewSchema,
  verificationBundleSchema,
  type VerificationBundle,
} from "./verification";
export const regionSelectionSchema = z
  .object({
    id: z.string().min(1).max(100),
    title: z.string().min(1).max(120),
    createdAt: z.string().datetime(),
    frames: z
      .array(
        z
          .object({
            frame: z.string().min(1).max(120),
            regionReview: regionReviewSchema,
          })
          .strict(),
      )
      .min(1)
      .max(12),
  })
  .strict();
export function selectedRegionReview(
  raw: VerificationBundle,
  selection: unknown,
) {
  const source = verificationBundleSchema.parse(raw),
    spec = regionSelectionSchema.parse(selection);
  if (
    spec.id === source.id ||
    new Set(spec.frames.map((f) => f.frame)).size !== spec.frames.length
  )
    throw Error("Use a separate batch with unique source frames");
  return verificationBundleSchema.parse({
    schema: 1,
    purpose: "perception_verification_only",
    id: spec.id,
    sourceCommit: source.sourceCommit,
    batch: { id: spec.id, title: spec.title, createdAt: spec.createdAt },
    annotations: [],
    frames: spec.frames.map((s) => {
      const frame = source.frames.find((f) => f.id === s.frame);
      if (!frame) throw Error("Selected source frame is missing");
      return {
        id: frame.id,
        provenance: frame.provenance,
        image: frame.image,
        regionReview: s.regionReview,
      };
    }),
  });
}
