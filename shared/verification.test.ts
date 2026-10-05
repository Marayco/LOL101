import { describe, expect, it } from "vitest";
import {
  annotate,
  mergeReview,
  validateMediaHeader,
  latestAnnotation,
  unknownLabels,
  verificationBundleSchema,
  verifyMedia,
  confirmedTeamColors,
  recordedPrediction,
  hasReviewedAbilityAnswer,
  restoreReviewMedia,
  reviewedAbilityValue,
} from "./verification";
const encoded =
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAIAAAAt/+nTAAAAbklEQVRYCdXBsQ3AMAzAMOn/o90LgsJLApESJ3ESJ3ESJ3ESJ3ESJ3FyMKzJA3IwrMkDcjCsyQNyMKzJA3IwrMkDEidxEidxEidxEidXDTvyR64aduSPXDXsyB+5atiRP3LVsCN/JE7iJE7iJO4DjlkKIXtiEg8AAAAASUVORK5CYII=";
const hash = "8c9759496d291a04cf172baf6779cb55476d0043921878440c497f7476b195f1";
const frame = {
  id: "sample",
  image: `data:image/png;base64,${encoded}`,
  provenance: {
    session: "exact-session",
    frameId: 15,
    captureMonotonic: 123.456,
    gameTime: 89.1,
    sourceType: "native_screenshot",
    sourceFile: "retained.png",
    sourceSha256: hash,
    imageSha256: hash,
    description: "test",
  },
  predictions: { count: 9 },
};
const sample = () =>
  verificationBundleSchema.parse({
    schema: 1,
    purpose: "perception_verification_only",
    id: "sample",
    sourceCommit: "a".repeat(40),
    frames: [frame],
    annotations: [],
  });
describe("perception verification", () => {
  it("keeps corrections, exact provenance and predictions separately", () => {
    const initial = sample();
    const labels = unknownLabels();
    labels.minions.enemy = { certainty: "counted", value: 0, color: "red" };
    const a = annotate(initial, "sample", labels);
    labels.garen = "visible";
    const b = annotate(a, "sample", labels);
    expect(b.annotations).toHaveLength(2);
    expect(latestAnnotation(b, "sample")?.revision).toBe(2);
    expect(b.annotations[0].provenance).toEqual(frame.provenance);
    expect(b.frames[0].predictions).toEqual({ count: 9 });
    expect(b.annotations[0].labels.garen).toBe("unknown");
    expect(initial.annotations).toEqual([]);
  });
  it("rejects label/frame substitution and ability claims from a still", () => {
    const b = annotate(sample(), "sample", unknownLabels());
    b.annotations[0].provenance.frameId = 16;
    expect(() => verificationBundleSchema.parse(b)).toThrow();
    const labels = unknownLabels();
    labels.abilities.Q = "observed";
    expect(() => annotate(sample(), "sample", labels)).toThrow();
  });
  it("unknown is distinct from explicit zero and affinity is distinct from color", () => {
    const labels = unknownLabels();
    labels.minions.ally = { certainty: "counted", value: 0, color: "red" };
    expect(
      annotate(sample(), "sample", labels).annotations[0].labels.minions.ally
        .value,
    ).toBe(0);
    labels.minions.enemy = { certainty: "unknown", value: 0, color: "blue" };
    expect(() => annotate(sample(), "sample", labels)).toThrow();
  });
  it("roundtrips a portable review and verifies media bytes", async () => {
    const b = annotate(sample(), "sample", unknownLabels());
    expect(
      verificationBundleSchema.parse(JSON.parse(JSON.stringify(b))),
    ).toEqual(b);
    await expect(verifyMedia(b)).resolves.toEqual(b);
    b.frames[0].image = "data:image/png;base64,Yg==";
    await expect(verifyMedia(b)).rejects.toThrow("media content");
  });
  it("rejects remote media, duplicate frames and nonfinite clocks", () => {
    const b = sample();
    b.frames.push(b.frames[0]);
    expect(() => verificationBundleSchema.parse(b)).toThrow();
    const c = sample();
    c.frames[0].image = "https://example.test/image.png";
    expect(() => verificationBundleSchema.parse(c)).toThrow();
    const d = sample();
    d.frames[0].provenance.captureMonotonic = NaN;
    expect(() => verificationBundleSchema.parse(d)).toThrow();
  });
});
it("does not promote a carried/default ability label merely because its clip was watched", () => {
  const b = sample();
  const record = {
    frame: "sample",
    provenance: b.frames[0].provenance,
    revision: 1,
    savedAt: "2026-10-04T12:00:00.000Z",
    labels: unknownLabels(),
  };
  record.labels.abilities.E = "observed";
  expect(hasReviewedAbilityAnswer(record, "E")).toBe(false);
  const watched = {
    ...record,
    reviewedMedia: "frame_and_clip" as const,
    answeredFields: [],
  };
  expect(hasReviewedAbilityAnswer(watched, "E")).toBe(false);
  expect(
    hasReviewedAbilityAnswer(
      { ...watched, answeredFields: ["abilities.E"] },
      "E",
    ),
  ).toBe(true);
  expect(
    hasReviewedAbilityAnswer(
      {
        ...watched,
        reviewedMedia: "frame_only",
        answeredFields: ["abilities.E"],
      },
      "E",
    ),
  ).toBe(false);
});

it("keeps legacy revisions exact and records scope/edits only on new answers", () => {
  const old = annotate(sample(), "sample", unknownLabels());
  const before = structuredClone(old.annotations);
  const next = annotate(
    old,
    "sample",
    unknownLabels(),
    "2026-10-04T12:00:00.000Z",
    {
      reviewerId: "11111111-1111-4111-8111-111111111111",
      reviewedMedia: "frame_only",
      editedFields: [],
    },
  );
  expect(next.annotations.slice(0, 1)).toEqual(before);
  expect(next.annotations[0]).not.toHaveProperty("reviewedMedia");
  expect(next.annotations[1].reviewedMedia).toBe("frame_only");
  expect(
    verificationBundleSchema.parse(JSON.parse(JSON.stringify(next))),
  ).toEqual(next);
});
it("uses only the explicitly confirmed recording's team colors, without rewriting labels", () => {
  const b = sample();
  expect(confirmedTeamColors(b)).toBeUndefined();
  b.id = "mac-160230";
  b.sourceCommit = "f2b0a035c28bbacef308387b9d84acc62d198c68";
  b.frames[0].provenance.session = "20261004T160230.120271Z";
  const before = structuredClone(b);
  expect(confirmedTeamColors(b)).toEqual({ ally: "blue", enemy: "red" });
  expect(b).toEqual(before);
  b.frames[0].provenance.session = "another-run";
  expect(confirmedTeamColors(b)).toBeUndefined();
});
it("never substitutes a nearby prediction, invented count or zero for an absent original", () => {
  const f = structuredClone(frame);
  expect(recordedPrediction(f as any)).toBeUndefined();
  f.predictions = {
    original: {
      kind: "original_recorded_prediction",
      session: f.provenance.session,
      frameId: f.provenance.frameId,
      captureMonotonic: f.provenance.captureMonotonic,
      imageSha256: hash,
      sourceFile: "original.json",
      sourceSha256: hash,
      minions: { enemy: 0 },
    },
  } as any;
  expect(recordedPrediction(f as any)?.minions).toEqual({ enemy: 0 });
  (f.predictions as any).original.frameId++;
  expect(recordedPrediction(f as any)).toBeUndefined();
});

it("preserves local corrections when importing unlabelled evidence again", () => {
  const saved = annotate(sample(), "sample", unknownLabels());
  const imported = mergeReview(saved, sample());
  expect(imported.annotations).toEqual(saved.annotations);
  const changed = sample();
  changed.frames[0].provenance.frameId = 200;
  expect(() => mergeReview(saved, changed)).toThrow("different source frames");
});
it("rejects oversized dimensions and disguised image/video payloads", () => {
  const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  new DataView(bytes.buffer).setUint32(16, 5000);
  expect(() => validateMediaHeader("data:image/png;", bytes)).toThrow(
    "dimensions",
  );
  expect(() => validateMediaHeader("data:video/mp4;", bytes)).toThrow(
    "media content",
  );
});

it("keeps distinct historical revisions even with identical values and timestamps", () => {
  const first = annotate(
    sample(),
    "sample",
    unknownLabels(),
    "2026-10-04T12:00:00.000Z",
  );
  const twice = annotate(
    first,
    "sample",
    unknownLabels(),
    first.annotations[0].savedAt,
  );
  const merged = mergeReview(first, twice);
  expect(merged.annotations).toEqual(twice.annotations);
  expect(mergeReview(merged, twice).annotations).toEqual(twice.annotations);
  const sparse = structuredClone(twice);
  sparse.annotations[1].revision = 5;
  expect(mergeReview(first, sparse).annotations.map((a) => a.revision)).toEqual(
    [1, 5],
  );
});

it("refuses conflicting historical revisions instead of inventing edits or losing attribution", () => {
  const original = annotate(sample(), "sample", unknownLabels());
  const incoming = structuredClone(original);
  incoming.annotations[0].reviewedMedia = "frame_only";
  const before = structuredClone(original);
  expect(() => mergeReview(original, incoming)).toThrow("share this revision");
  expect(original).toEqual(before);
});

it("repairs exact media bytes while retaining all labels and refusing changed or missing history", async () => {
  const b = annotate(sample(), "sample", unknownLabels());
  const broken = structuredClone(b);
  delete (broken.frames[0] as any).image;
  const repaired = restoreReviewMedia(broken, sample());
  expect(repaired).toEqual(b);
  await expect(verifyMedia(repaired)).resolves.toEqual(b);
  broken.frames[0].provenance.captureMonotonic++;
  expect(() => restoreReviewMedia(broken, sample())).toThrow("source changed");
  const noHistory = structuredClone(b);
  delete (noHistory as any).annotations;
  expect(() => restoreReviewMedia(noHistory, sample())).toThrow(
    "portable backup",
  );
});

it("rejects fabricated clip scope on a still and unaligned source predictions", () => {
  expect(() =>
    annotate(sample(), "sample", unknownLabels(), undefined, {
      reviewedMedia: "frame_and_clip",
    }),
  ).toThrow("requires a clip");
  const f = sample().frames[0];
  f.predictions = {
    original: {
      kind: "original_recorded_prediction",
      ...f.provenance,
      minions: { enemy: 5 },
    },
  };
  expect(recordedPrediction(f)?.minions?.enemy).toBe(5);
  (f.predictions.original as any).imageSha256 = "f".repeat(64);
  expect(recordedPrediction(f)).toBeUndefined();
  (f.predictions.original as any).imageSha256 = f.provenance.imageSha256;
  (f.predictions.original as any).captureMonotonic++;
  expect(recordedPrediction(f)).toBeUndefined();
});

it("bounds imports by UTF-8 bytes, including prediction metadata", () => {
  const b = sample();
  b.frames[0].predictions = { oversized: "\u754c".repeat(8_340_000) };
  expect(() => verificationBundleSchema.parse(b)).toThrow("25 MB");
});

it("never initializes clip answers from still labels and retains explicit clip answers after note edits", () => {
  const b = annotate(sample(), "sample", unknownLabels());
  // This synthetic history exercises reading only; actual clip/schema validity is tested separately.
  b.annotations[0].labels.abilities.E = "observed";
  expect(reviewedAbilityValue(b, "sample", "E")).toBe("unknown");
  b.annotations[0].reviewedMedia = "frame_and_clip";
  expect(reviewedAbilityValue(b, "sample", "E")).toBe("unknown");
  b.annotations[0].answeredFields = ["abilities.E"];
  expect(reviewedAbilityValue(b, "sample", "E")).toBe("observed");
  b.annotations.push({
    ...structuredClone(b.annotations[0]),
    revision: 2,
    answeredFields: ["notes"],
  });
  expect(reviewedAbilityValue(b, "sample", "E")).toBe("observed");
  b.annotations[1].labels.abilities.E = "not_observed";
  expect(reviewedAbilityValue(b, "sample", "E")).toBe("unknown");
});
it("point labels roundtrip exact dimensions and provenance without changing counts or old labels", async () => {
  const initial = sample(),
    labels = unknownLabels();
  labels.localization = {
    schema: 1,
    coordinateSpace: "normalized_original_image",
    width: 64,
    height: 32,
    points: [
      {
        id: "b3595eaa-8f23-4d17-9122-4f209ccafded",
        target: "garen",
        anchor: "nameplate_center",
        x: 0.25,
        y: 0.5,
      },
    ],
  };
  const saved = annotate(initial, "sample", labels);
  expect(saved.annotations[0].provenance).toEqual(frame.provenance);
  expect(saved.annotations[0].labels.minions).toEqual(unknownLabels().minions);
  expect(saved.annotations[0].labels.garen).toBe("unknown");
  expect(
    await verifyMedia(
      verificationBundleSchema.parse(JSON.parse(JSON.stringify(saved))),
    ),
  ).toEqual(saved);
  labels.localization.width = 65;
  expect(() => annotate(initial, "sample", labels)).toThrow("dimensions");
  labels.localization.width = 64;
  labels.localization.points[0].x = 1.1;
  expect(() => annotate(initial, "sample", labels)).toThrow();
});
it("exact capture observations keep unknown counts distinct from zero and absent fields", () => {
  const b = sample(),
    f = b.frames[0];
  f.predictions = {
    original: {
      kind: "original_recorded_prediction",
      session: f.provenance.session,
      frameId: f.provenance.frameId,
      captureMonotonic: f.provenance.captureMonotonic,
      imageSha256: f.provenance.imageSha256,
      sourceFile: "verify-observation-00.json",
      sourceSha256: "a".repeat(64),
      minions: { ally: null, enemy: 0 },
      garen: "unknown",
      observationMethod: "capture_time_bar_detector",
      detectionScope: "masked_gameplay_region",
    },
  };
  expect(recordedPrediction(f)?.minions).toEqual({ ally: null, enemy: 0 });
  (f.predictions.original as any).captureMonotonic += 0.001;
  expect(recordedPrediction(f)).toBeUndefined();
});
