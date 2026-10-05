/** Portable completed answers + original stills. No network, clips or raw recordings. */
import {
  verificationBundleSchema,
  latestAnnotation,
  frameAnswerComplete,
  type VerificationBundle,
} from "./verification";
import { batchStateSchema, type BatchState } from "./verification-batch";
export const COMPLETED_ZIP_LIMIT = 8 * 1024 * 1024;
const encoder = new TextEncoder();
function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
export function completedReviewZip(
  raw: VerificationBundle,
  rawState: BatchState,
) {
  const bundle = verificationBundleSchema.parse(raw),
    state = batchStateSchema.parse(rawState);
  if (
    state.phase !== "completed" ||
    bundle.frames.some(
      (f) => !frameAnswerComplete(f, latestAnnotation(bundle, f.id)?.labels),
    )
  )
    throw Error("Only a completed, locked batch can be exported as ZIP.");
  if (
    state.request &&
    (state.request.reviewId !== bundle.id ||
      state.request.frameCount !== bundle.frames.length ||
      state.request.annotationCount !== bundle.annotations.length)
  )
    throw Error("Completion identity does not match the batch.");
  if (bundle.frames.some((f) => /[\\/]/.test(f.provenance.sourceFile)))
    throw Error(
      "ZIP requires portable source filenames. Use your local backup instead.",
    );
  const files: { name: string; bytes: Uint8Array }[] = [];
  const frames = bundle.frames.map((frame, i) => {
    const file = `stills/frame-${String(i + 1).padStart(3, "0")}.${frame.image.startsWith("data:image/png;") ? "png" : "jpg"}`;
    const bytes = Uint8Array.from(atob(frame.image.split(",")[1]), (c) =>
      c.charCodeAt(0),
    );
    files.push({ name: file, bytes });
    return {
      id: frame.id,
      provenance: frame.provenance,
      file,
      ...(frame.regionReview ? { regionReview: frame.regionReview } : {}),
    };
  });
  const manifest = {
    schema: 1,
    purpose: "completed_perception_review",
    reviewId: bundle.id,
    sourceCommit: bundle.sourceCommit,
    completion: state,
    frames,
    annotations: bundle.annotations,
    mediaScope: "original_stills_only",
    localizationSemantics:
      "Point anchors are separate labels, never bounding boxes. Counts remain independent.",
  };
  const json = JSON.stringify(manifest, null, 2);
  if (/(\/Users\/|\/home\/|[A-Za-z]:\\)/.test(json))
    throw Error(
      "ZIP contains a private path in an answer or identifier. Use your local backup instead.",
    );
  files.unshift({ name: "completed-review.json", bytes: encoder.encode(json) });
  const names = files.map((f) => encoder.encode(f.name));
  const size = files.reduce(
    (sum, f, i) =>
      sum + 30 + names[i].length + f.bytes.length + 46 + names[i].length,
    22,
  );
  if (size > COMPLETED_ZIP_LIMIT)
    throw Error(
      "Completed ZIP exceeds the 8 MB attachment limit. Use your local backup instead.",
    );
  const zip = new Uint8Array(size),
    view = new DataView(zip.buffer);
  const offsets: number[] = [],
    crcs: number[] = [];
  let at = 0;
  files.forEach((f, i) => {
    offsets.push(at);
    crcs.push(crc32(f.bytes));
    view.setUint32(at, 0x04034b50, true);
    view.setUint16(at + 4, 20, true);
    view.setUint16(at + 6, 0x800, true);
    view.setUint16(at + 12, 33, true);
    view.setUint32(at + 14, crcs[i], true);
    view.setUint32(at + 18, f.bytes.length, true);
    view.setUint32(at + 22, f.bytes.length, true);
    view.setUint16(at + 26, names[i].length, true);
    zip.set(names[i], at + 30);
    zip.set(f.bytes, at + 30 + names[i].length);
    at += 30 + names[i].length + f.bytes.length;
  });
  const central = at;
  files.forEach((f, i) => {
    view.setUint32(at, 0x02014b50, true);
    view.setUint16(at + 4, 20, true);
    view.setUint16(at + 6, 20, true);
    view.setUint16(at + 8, 0x800, true);
    view.setUint16(at + 14, 33, true);
    view.setUint32(at + 16, crcs[i], true);
    view.setUint32(at + 20, f.bytes.length, true);
    view.setUint32(at + 24, f.bytes.length, true);
    view.setUint16(at + 28, names[i].length, true);
    view.setUint32(at + 42, offsets[i], true);
    zip.set(names[i], at + 46);
    at += 46 + names[i].length;
  });
  view.setUint32(at, 0x06054b50, true);
  view.setUint16(at + 8, files.length, true);
  view.setUint16(at + 10, files.length, true);
  view.setUint32(at + 12, at - central, true);
  view.setUint32(at + 16, central, true);
  return zip;
}
