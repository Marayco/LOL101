import { expect, test } from "vitest";
import fixture from "../tests/fixtures/verification.json";
import {
  chooseRegionClassification,
  chooseRegionDetail,
  regionAnswerSchema,
  regionClassificationChoices,
  regionDetailGroup,
  isRegionDetailAllowed,
  type RegionAnswer,
} from "./region-answer";
import { selectedRegionReview } from "./region-review";
import {
  annotate,
  frameAnswerComplete,
  mergeReview,
  unknownLabels,
  verificationBundleSchema,
} from "./verification";
import { annotationDigest } from "./verification-batch";
import { completedReviewZip } from "./verification-zip";

async function digest(value: string | Uint8Array) {
  const bytes =
    typeof value === "string"
      ? new TextEncoder().encode(value)
      : new Uint8Array(value);
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}
function review() {
  const source = verificationBundleSchema.parse(fixture);
  return selectedRegionReview(source, {
    id: "region-detail-legacy-fixture",
    title: "Legacy regional answers",
    createdAt: "2026-10-06T04:00:00.000Z",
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
              selectionReason: "unresolved_candidate",
            },
          ],
        },
      },
    ],
  });
}

test("all five legacy primary answers remain exact and complete without a detail", () => {
  for (const [classification] of regionClassificationChoices) {
    const answer = { regionId: "candidate-1", classification };
    expect(regionAnswerSchema.parse(answer)).toEqual(answer);
    expect(regionAnswerSchema.parse(answer)).not.toHaveProperty("detail");
    const bundle = review();
    const labels = { ...unknownLabels(), regionAnswers: [answer] };
    expect(frameAnswerComplete(bundle.frames[0], labels)).toBe(true);
    expect(
      annotate(bundle, bundle.frames[0].id, labels).annotations[0].labels
        .regionAnswers,
    ).toEqual([answer]);
  }
});

test("all optional details parse only with their exact primary family; minion types share both teams", () => {
  let allowed = 0;
  for (const [classification] of regionClassificationChoices) {
    const group = regionDetailGroup(classification);
    for (const [detail] of group?.choices ?? []) {
      const answer = { regionId: "candidate-1", classification, detail };
      expect(
        regionAnswerSchema.parse(JSON.parse(JSON.stringify(answer))),
      ).toEqual(answer);
      allowed++;
      for (const [other] of regionClassificationChoices)
        expect(
          regionAnswerSchema.safeParse({ ...answer, classification: other })
            .success,
        ).toBe(isRegionDetailAllowed(other, detail));
    }
  }
  expect(allowed).toBe(17);
  for (const detail of [null, "unknown", "garen_visible", { garen: true }])
    expect(
      regionAnswerSchema.safeParse({
        regionId: "candidate-1",
        classification: "not_minion",
        detail,
      }).success,
    ).toBe(false);
  expect(
    regionAnswerSchema.safeParse({
      regionId: "candidate-1",
      classification: "not_minion",
      detail: "garen",
      box: {},
    }).success,
  ).toBe(false);
});

test("human minion subtype is optional, persists across a team correction and clears for non-minions", () => {
  let answers = chooseRegionClassification(
    undefined,
    "candidate-1",
    "enemy_minion",
  );
  const generic = JSON.stringify(answers);
  for (const [detail] of regionDetailGroup("enemy_minion")!.choices) {
    const typed = chooseRegionDetail(answers, "candidate-1", detail);
    expect(regionAnswerSchema.parse(typed[0])).toEqual(typed[0]);
    expect(
      chooseRegionClassification(typed, "candidate-1", "friendly_minion")[0],
    ).toEqual({
      regionId: "candidate-1",
      classification: "friendly_minion",
      detail,
    });
    expect(
      chooseRegionClassification(typed, "candidate-1", "not_minion")[0],
    ).not.toHaveProperty("detail");
    expect(JSON.stringify(chooseRegionDetail(typed, "candidate-1"))).toBe(
      generic,
    );
  }
});

test("repeated primary clicks preserve detail; another primary clears only its incompatible detail", () => {
  const original: RegionAnswer[] = [
    { regionId: "candidate-1", classification: "not_minion", detail: "garen" },
    {
      regionId: "candidate-2",
      classification: "obscured_multiple_unsure",
      detail: "target_covered",
    },
  ];
  const before = JSON.stringify(original);
  const repeated = chooseRegionClassification(
    original,
    "candidate-1",
    "not_minion",
  );
  expect(repeated).toEqual(original);
  const changed = chooseRegionClassification(
    original,
    "candidate-1",
    "obscured_multiple_unsure",
  );
  expect(changed).toEqual([
    { regionId: "candidate-1", classification: "obscured_multiple_unsure" },
    original[1],
  ]);
  expect(changed[1]).toBe(original[1]);
  expect(changed[0]).not.toHaveProperty("detail");
  expect(JSON.stringify(original)).toBe(before);
});

test("explicit generic clearing preserves primary answer, target order and other details", () => {
  const first = chooseRegionClassification(
    undefined,
    "candidate-1",
    "not_minion",
  );
  const second = chooseRegionClassification(
    first,
    "candidate-2",
    "enemy_minion",
  );
  const detail = chooseRegionDetail(
    second,
    "candidate-1",
    "spell_effect_projectile",
  );
  expect(detail[0]).toEqual({
    regionId: "candidate-1",
    classification: "not_minion",
    detail: "spell_effect_projectile",
  });
  expect(chooseRegionDetail(detail, "candidate-1")).toEqual(second);
  expect(chooseRegionDetail(detail, "candidate-1")[0]).not.toHaveProperty(
    "detail",
  );
  expect(second[0]).not.toHaveProperty("detail");
});

test("details cannot answer an unanswered target or cross a primary family", () => {
  expect(() => chooseRegionDetail([], "candidate-1", "garen")).toThrow(
    "matching primary",
  );
  const answers: RegionAnswer[] = [
    { regionId: "candidate-1", classification: "enemy_minion" },
  ];
  expect(() => chooseRegionDetail(answers, "candidate-1", "garen")).toThrow(
    "matching primary",
  );
  expect(() =>
    chooseRegionDetail(answers, "missing", "target_covered"),
  ).toThrow();
  expect(answers).toEqual([
    { regionId: "candidate-1", classification: "enemy_minion" },
  ]);
});

test("pre-change schema-1 generic fixture keeps identical bundle, annotation digest and canonical ZIP bytes", async () => {
  const empty = review();
  const bundle = annotate(
    empty,
    empty.frames[0].id,
    {
      ...unknownLabels(),
      regionAnswers: [
        { regionId: "candidate-1", classification: "not_minion" },
      ],
    },
    "2026-10-06T04:01:00.000Z",
  );
  const zip = completedReviewZip(bundle, {
    schema: 1,
    phase: "completed",
    origin: "legacy",
    lockedAt: "2026-10-06T04:02:00.000Z",
  });
  // Measured from clean 08b5ea7 before the optional field existed.
  expect(await digest(JSON.stringify(bundle))).toBe(
    "dcaab65c6aea971da279eba73474ad7bb55f8253fa82b80d83be16bcd6cabefc",
  );
  expect(await annotationDigest(bundle)).toBe(
    "e02026d97464db506351a439b6a7f7902735ba65c8150c6b887e85681d54483a",
  );
  expect(zip.byteLength).toBe(3360);
  expect(await digest(zip)).toBe(
    "f32f4f9b2fd06412f8ca1e9fb77a6adffe8c3bc15a07bfa62f688ef325005955",
  );
});

test("detailed backup imports and revisions preserve exact target/media provenance and generic history", () => {
  const source = review();
  const generic = annotate(
    source,
    source.frames[0].id,
    {
      ...unknownLabels(),
      regionAnswers: [
        { regionId: "candidate-1", classification: "not_minion" },
      ],
    },
    "2026-10-06T04:01:00.000Z",
  );
  const detailed = annotate(
    generic,
    source.frames[0].id,
    {
      ...generic.annotations[0].labels,
      regionAnswers: [
        {
          regionId: "candidate-1",
          classification: "not_minion",
          detail: "garen",
        },
      ],
    },
    "2026-10-06T04:02:00.000Z",
    { editedFields: ["regionAnswers"], answeredFields: ["regionAnswers"] },
  );
  const restored = verificationBundleSchema.parse(
    JSON.parse(JSON.stringify(detailed)),
  );
  expect(restored).toEqual(detailed);
  expect(mergeReview(generic, restored)).toEqual(detailed);
  expect(restored.annotations[0]).toEqual(generic.annotations[0]);
  expect(restored.annotations[0].labels.regionAnswers![0]).not.toHaveProperty(
    "detail",
  );
  expect(restored.frames).toEqual(source.frames);
  expect(restored.annotations[1].provenance).toEqual(
    source.frames[0].provenance,
  );
  expect(restored.annotations[1].labels.minions).toEqual(
    unknownLabels().minions,
  );
  expect(restored.annotations[1].labels.localization).toBeUndefined();
});
