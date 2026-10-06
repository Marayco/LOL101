import { z } from "zod";

export const regionClassificationChoices = [
  ["friendly_minion", "Friendly minion"],
  ["enemy_minion", "Enemy minion"],
  ["not_minion", "Not a minion"],
  ["obscured_multiple_unsure", "Obscured / multiple / unsure"],
  ["skipped", "Skip this region"],
] as const;

const notMinionDetails = [
  ["garen", "Garen"],
  ["vex", "Vex"],
  ["turret_building", "Turret / building"],
  ["spell_effect_projectile", "Spell effect / projectile"],
  ["empty_ground", "Empty ground"],
] as const;
const unsureDetails = [
  ["target_covered", "Target covered"],
  ["multiple_at_marker", "Several objects at marker"],
  ["minion_team_unclear", "Minion team unclear"],
  ["too_small_blurry", "Too small / blurry"],
] as const;
const minionDetails = [
  ["minion_caster", "Caster minion"],
  ["minion_melee", "Melee minion (normal)"],
  ["minion_cannon_siege", "Cannon / siege minion"],
  ["minion_type_unclear", "Minion type unclear"],
] as const;

const regionClassificationSchema = z.enum(
  regionClassificationChoices.map(([classification]) => classification),
);
const regionDetailSchema = z.enum([
  ...notMinionDetails.map(([detail]) => detail),
  ...unsureDetails.map(([detail]) => detail),
  ...minionDetails.map(([detail]) => detail),
]);
export type RegionClassification = z.infer<typeof regionClassificationSchema>;
export type RegionDetail = z.infer<typeof regionDetailSchema>;

/** Optional human context about the pointed target, never a count or a box. */
export function regionDetailGroup(classification: RegionClassification) {
  if (classification === "friendly_minion" || classification === "enemy_minion")
    return {
      question: "Which minion type is at the marker?",
      choices: minionDetails,
    };
  if (classification === "not_minion")
    return { question: "What is at the marker?", choices: notMinionDetails };
  if (classification === "obscured_multiple_unsure")
    return { question: "What makes this uncertain?", choices: unsureDetails };
  return undefined;
}
export function isRegionDetailAllowed(
  classification: RegionClassification,
  detail: RegionDetail,
) {
  return (
    regionDetailGroup(classification)?.choices.some(
      ([value]) => value === detail,
    ) ?? false
  );
}
export const regionAnswerSchema = z
  .object({
    regionId: z.string().regex(/^[a-z0-9-]{1,40}$/),
    classification: regionClassificationSchema,
    // No default: generic schema-1 answers retain their original serialized form.
    detail: regionDetailSchema.optional(),
  })
  .strict()
  .superRefine((answer, ctx) => {
    if (
      answer.detail &&
      !isRegionDetailAllowed(answer.classification, answer.detail)
    )
      ctx.addIssue({
        code: "custom",
        path: ["detail"],
        message: "Target detail does not match the classification",
      });
  });
export type RegionAnswer = z.infer<typeof regionAnswerSchema>;

function replaceAnswer(
  answers: readonly RegionAnswer[] | undefined,
  next: RegionAnswer,
) {
  return answers?.some((answer) => answer.regionId === next.regionId)
    ? answers.map((answer) =>
        answer.regionId === next.regionId ? next : answer,
      )
    : [...(answers ?? []), next];
}

/** A primary click retains a compatible detail and changes only this target. */
export function chooseRegionClassification(
  answers: readonly RegionAnswer[] | undefined,
  regionId: string,
  classification: RegionClassification,
) {
  const previous = answers?.find((answer) => answer.regionId === regionId);
  const next: RegionAnswer = { regionId, classification };
  if (
    previous?.detail &&
    isRegionDetailAllowed(classification, previous.detail)
  )
    next.detail = previous.detail;
  return replaceAnswer(answers, next);
}

/** Clearing an optional detail keeps the original primary answer complete. */
export function chooseRegionDetail(
  answers: readonly RegionAnswer[] | undefined,
  regionId: string,
  detail?: RegionDetail,
) {
  const previous = answers?.find((answer) => answer.regionId === regionId);
  if (
    !previous ||
    (detail && !isRegionDetailAllowed(previous.classification, detail))
  )
    throw Error("Choose a matching primary answer before its target detail");
  const next: RegionAnswer = {
    regionId,
    classification: previous.classification,
  };
  if (detail) next.detail = detail;
  return replaceAnswer(answers, next);
}
