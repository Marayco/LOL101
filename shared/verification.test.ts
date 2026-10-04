import { describe, expect, it } from "vitest";
import {
  annotate,
  mergeReview,
  validateMediaHeader,
  latestAnnotation,
  unknownLabels,
  verificationBundleSchema,
  verifyMedia,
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
