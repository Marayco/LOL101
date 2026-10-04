import { z } from "zod";

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const count = z
  .object({
    certainty: z.enum(["counted", "unknown", "ambiguous"]),
    value: z.number().int().min(0).max(40).nullable(),
    color: z.enum(["blue", "red", "mixed", "other", "unknown"]),
  })
  .refine(
    (v) => (v.certainty === "counted" ? v.value !== null : v.value === null),
    "Only an explicit count may have a numeric value",
  );
const ability = z.enum(["observed", "not_observed", "unknown", "ambiguous"]);
export const verificationLabelsSchema = z.object({
  minions: z.object({ ally: count, enemy: count, unassigned: count }),
  garen: z.enum(["visible", "absent", "unknown", "ambiguous"]),
  abilities: z.object({ Q: ability, W: ability, E: ability, R: ability }),
  notes: z.string().max(2000),
});
export type VerificationLabels = z.infer<typeof verificationLabelsSchema>;
const provenanceSchema = z.object({
  session: z.string().min(1).max(100),
  frameId: z.number().int().nonnegative(),
  captureMonotonic: z.number().nonnegative(),
  gameTime: z.number().nonnegative(),
  observedEpochMs: z.number().nonnegative().optional(),
  sourceType: z.enum(["native_screenshot", "recorded_video_frame"]),
  sourceFile: z.string().max(200),
  sourceSha256: sha,
  imageSha256: sha,
  frameIndex: z.number().int().nonnegative().optional(),
  description: z.string().max(500),
});
const frameSchema = z
  .object({
    id: z.string().min(1).max(120),
    provenance: provenanceSchema,
    image: z
      .string()
      .max(3_000_000)
      .regex(/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/),
    predictions: z.record(z.string(), z.unknown()).optional(),
    clip: z
      .object({
        video: z
          .string()
          .max(8_000_000)
          .regex(/^data:video\/mp4;base64,[A-Za-z0-9+/=]+$/),
        sha256: sha,
        samples: z
          .array(
            z.object({
              frameId: z.number().int().nonnegative(),
              captureMonotonic: z.number().nonnegative(),
              gameTime: z.number().nonnegative(),
            }),
          )
          .min(2)
          .max(50),
        presentationTimelineCompressed: z.literal(true),
      })
      .optional(),
  })
  .superRefine((frame, ctx) => {
    if (!frame.clip) return;
    const samples = frame.clip.samples;
    if (
      !samples.some(
        (s) =>
          s.frameId === frame.provenance.frameId &&
          s.captureMonotonic === frame.provenance.captureMonotonic &&
          s.gameTime === frame.provenance.gameTime,
      )
    )
      ctx.addIssue({
        code: "custom",
        message: "Clip must include its exact source frame",
      });
    if (
      samples.some(
        (s, i) =>
          i > 0 &&
          (s.captureMonotonic <= samples[i - 1].captureMonotonic ||
            s.frameId <= samples[i - 1].frameId),
      )
    )
      ctx.addIssue({
        code: "custom",
        message: "Clip capture samples must be ordered",
      });
  });
const revisionSchema = z.object({
  frame: z.string(),
  provenance: provenanceSchema,
  revision: z.number().int().positive(),
  savedAt: z.string().datetime(),
  labels: verificationLabelsSchema,
});
export const verificationBundleSchema = z
  .object({
    schema: z.literal(1),
    purpose: z.literal("perception_verification_only"),
    id: z.string().min(1).max(100),
    sourceCommit: z.string().regex(/^[a-f0-9]{40}$/),
    frames: z.array(frameSchema).min(1).max(100),
    annotations: z.array(revisionSchema).max(10000).default([]),
  })
  .superRefine((v, ctx) => {
    if (JSON.stringify(v).length > 25_000_000)
      ctx.addIssue({
        code: "custom",
        message: "Review exceeds the 25 MB limit",
      });
    const revisions = new Set<string>();
    const ids = new Set<string>();
    for (const f of v.frames) {
      if (ids.has(f.id))
        ctx.addIssue({ code: "custom", message: "Duplicate frame ID" });
      ids.add(f.id);
    }
    for (const a of v.annotations) {
      const key = `${a.frame}:${a.revision}`;
      if (revisions.has(key))
        ctx.addIssue({
          code: "custom",
          message: "Duplicate correction revision",
        });
      revisions.add(key);
      const f = v.frames.find((f) => f.id === a.frame);
      if (!f || JSON.stringify(a.provenance) !== JSON.stringify(f.provenance))
        ctx.addIssue({
          code: "custom",
          message: "Annotation provenance does not match its frame",
        });
      if (
        !f?.clip &&
        Object.values(a.labels.abilities).some(
          (x) => x === "observed" || x === "not_observed",
        )
      )
        ctx.addIssue({
          code: "custom",
          message: "Ability-use labels require a clip",
        });
    }
  });
export type VerificationBundle = z.infer<typeof verificationBundleSchema>;
export function unknownLabels(): VerificationLabels {
  const c = () => ({
    certainty: "unknown" as const,
    value: null,
    color: "unknown" as const,
  });
  return {
    minions: { ally: c(), enemy: c(), unassigned: c() },
    garen: "unknown",
    abilities: { Q: "unknown", W: "unknown", E: "unknown", R: "unknown" },
    notes: "",
  };
}
export function latestAnnotation(bundle: VerificationBundle, id: string) {
  return bundle.annotations
    .filter((a) => a.frame === id)
    .sort((a, b) => b.revision - a.revision)[0];
}
export function annotate(
  bundle: VerificationBundle,
  frameId: string,
  labels: VerificationLabels,
  savedAt = new Date().toISOString(),
) {
  const frame = bundle.frames.find((f) => f.id === frameId);
  if (!frame) throw new Error("Frame missing");
  return verificationBundleSchema.parse({
    ...bundle,
    annotations: [
      ...bundle.annotations,
      {
        frame: frameId,
        provenance: frame.provenance,
        revision: (latestAnnotation(bundle, frameId)?.revision ?? 0) + 1,
        savedAt,
        labels,
      },
    ],
  });
}
function mediaBytes(url: string): Uint8Array<ArrayBuffer> {
  const binary = atob(url.split(",")[1]);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}
export function validateMediaHeader(url: string, bytes: Uint8Array) {
  const fail = () => {
    throw new Error("Invalid or unsupported media content.");
  };
  let width = 0,
    height = 0;
  if (url.startsWith("data:image/png;")) {
    if (
      bytes.length < 33 ||
      [137, 80, 78, 71, 13, 10, 26, 10].some((v, i) => bytes[i] !== v) ||
      String.fromCharCode(...bytes.slice(12, 16)) !== "IHDR"
    )
      return fail();
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    width = view.getUint32(16);
    height = view.getUint32(20);
  } else if (url.startsWith("data:image/jpeg;")) {
    if (bytes[0] !== 255 || bytes[1] !== 216) return fail();
    let p = 2;
    for (let n = 0; n < 512 && p + 4 < bytes.length; n++) {
      if (bytes[p++] !== 255) return fail();
      while (bytes[p] === 255) p++;
      const marker = bytes[p++];
      if (marker === 218 || marker === 217) break;
      if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
      const size = (bytes[p] << 8) | bytes[p + 1];
      if (size < 2 || p + size > bytes.length) return fail();
      if ([192, 193, 194].includes(marker)) {
        if (size < 8) return fail();
        height = (bytes[p + 3] << 8) | bytes[p + 4];
        width = (bytes[p + 5] << 8) | bytes[p + 6];
        break;
      }
      p += size;
    }
  } else {
    if (
      bytes.length < 16 ||
      String.fromCharCode(...bytes.slice(4, 8)) !== "ftyp"
    )
      return fail();
    const size = new DataView(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength,
    ).getUint32(0);
    if (size < 16 || size > bytes.length) return fail();
    const dimensions: [number, number][] = [];
    let atoms = 0;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    function walk(start: number, end: number, depth: number) {
      if (depth > 4) return fail();
      for (let p = start; p < end;) {
        if (++atoms > 2048 || p + 8 > end) return fail();
        let size = view.getUint32(p),
          header = 8;
        if (size === 1) {
          if (p + 16 > end) return fail();
          const large = view.getBigUint64(p + 8);
          if (large > BigInt(bytes.length)) return fail();
          size = Number(large);
          header = 16;
        }
        if (size === 0) size = end - p;
        if (size < header || p + size > end) return fail();
        const type = String.fromCharCode(...bytes.slice(p + 4, p + 8));
        if (type === "moov" || type === "trak")
          walk(p + header, p + size, depth + 1);
        if (type === "tkhd" && size >= header + 84) {
          const w = view.getUint32(p + size - 8) / 65536,
            h = view.getUint32(p + size - 4) / 65536;
          if (w || h) dimensions.push([w, h]);
        }
        p += size;
      }
    }
    walk(0, bytes.length, 0);
    if (
      !dimensions.length ||
      dimensions.some(
        ([w, h]) => w < 1 || h < 1 || w > 4096 || h > 2160 || w * h > 8_847_360,
      )
    )
      throw new Error(
        "Video dimensions exceed supported bounds or are missing.",
      );
    return;
  }
  if (
    width < 1 ||
    height < 1 ||
    width > 4096 ||
    height > 2160 ||
    width * height > 8_847_360
  )
    throw new Error("Image dimensions exceed the supported bounds.");
}

export async function verifyMedia(bundle: VerificationBundle) {
  async function verify(url: string, expected: string) {
    const bytes = mediaBytes(url);
    validateMediaHeader(url, bytes);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const actual = Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    if (actual !== expected)
      throw new Error("Media checksum mismatch; labels were not loaded.");
  }
  for (const f of bundle.frames) {
    await verify(f.image, f.provenance.imageSha256);
    if (typeof createImageBitmap === "function") {
      const bitmap = await createImageBitmap(
        new Blob([mediaBytes(f.image)], {
          type: f.image.slice(5, f.image.indexOf(";")),
        }),
      );
      const valid =
        bitmap.width > 0 &&
        bitmap.height > 0 &&
        bitmap.width <= 4096 &&
        bitmap.height <= 2160;
      bitmap.close();
      if (!valid) throw new Error("Decoded image exceeds supported bounds.");
    }
    if (f.clip) await verify(f.clip.video, f.clip.sha256);
  }
  return bundle;
}

/** Merge imported correction history without erasing locally saved labels. */
export function mergeReview(
  saved: VerificationBundle,
  incoming: VerificationBundle,
): VerificationBundle {
  if (saved.id !== incoming.id) return incoming;
  if (
    saved.sourceCommit !== incoming.sourceCommit ||
    saved.frames.length !== incoming.frames.length ||
    saved.frames.some(
      (f, i) =>
        f.id !== incoming.frames[i].id ||
        JSON.stringify(f.provenance) !==
          JSON.stringify(incoming.frames[i].provenance),
    )
  )
    throw new Error(
      "A saved review with this ID has different source frames. Nothing was replaced.",
    );
  const annotations = [...saved.annotations];
  for (const a of incoming.annotations) {
    if (
      annotations.some(
        (old) =>
          old.frame === a.frame &&
          old.savedAt === a.savedAt &&
          JSON.stringify(old.labels) === JSON.stringify(a.labels),
      )
    )
      continue;
    const revision =
      Math.max(
        0,
        ...annotations
          .filter((old) => old.frame === a.frame)
          .map((old) => old.revision),
      ) + 1;
    annotations.push({ ...a, revision });
  }
  return verificationBundleSchema.parse({ ...incoming, annotations });
}
