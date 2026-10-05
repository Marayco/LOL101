/** Additive data acceptance, separate from immutable answers and completion receipts. */
import { z } from "zod";
import { COMPLETED_ZIP_LIMIT } from "./verification-zip";
const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const DATASET_BODY_LIMIT = Math.ceil(COMPLETED_ZIP_LIMIT / 3) * 4 + 1024;
export const datasetUploadSchema = z
  .object({
    schema: z.literal(1),
    zipSha256: sha,
    zipBase64: z
      .string()
      .min(1)
      .max(Math.ceil(COMPLETED_ZIP_LIMIT / 3) * 4)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  })
  .strict();
export const datasetReceiptSchema = z
  .object({
    schema: z.literal(1),
    completionId: z.string().uuid(),
    reviewId: z.string().min(1).max(100),
    packetId: sha,
    reviewerId: z.string().uuid(),
    annotationsSha256: sha,
    zipSha256: sha,
    bytes: z.number().int().min(1).max(COMPLETED_ZIP_LIMIT),
    frameCount: z.number().int().min(1).max(100),
    annotationCount: z.number().int().min(1).max(10000),
    acceptedAt: z.string().datetime(),
  })
  .strict();
export type DatasetReceipt = z.infer<typeof datasetReceiptSchema>;
