import type {
  VerificationBundle,
  VerificationLabels,
} from "../../shared/verification";
const choices = [
  ["friendly_minion", "Friendly minion"],
  ["enemy_minion", "Enemy minion"],
  ["not_minion", "Not a minion"],
  ["obscured_multiple_unsure", "Obscured / multiple / unsure"],
  ["skipped", "Skip this region"],
] as const;
export function VerifyRegions({
  frame,
  value,
  disabled,
  onChange,
}: {
  frame: VerificationBundle["frames"][number];
  value: VerificationLabels["regionAnswers"];
  disabled: boolean;
  onChange: (answers: NonNullable<VerificationLabels["regionAnswers"]>) => void;
}) {
  return (
    <fieldset className="verify-form" disabled={disabled}>
      <legend>Is this a minion?</legend>
      <p>
        Classify only each numbered box. If it contains several objects or you
        cannot identify one, choose Obscured / multiple / unsure or skip. Boxes
        are prompts, not object bounds. Other areas have not been reviewed.
      </p>
      {frame.regionReview?.regions.map((region, i) => (
        <div
          key={region.id}
          className="verify-region-answers"
          role="group"
          aria-label={`Region ${i + 1}`}
        >
          <strong>Region {i + 1}</strong>
          {choices.map(([classification, label]) => (
            <button
              type="button"
              key={classification}
              aria-pressed={
                value?.some(
                  (a) =>
                    a.regionId === region.id &&
                    a.classification === classification,
                ) ?? false
              }
              onClick={() =>
                onChange([
                  ...(value ?? []).filter((a) => a.regionId !== region.id),
                  { regionId: region.id, classification },
                ])
              }
            >
              {label}
            </button>
          ))}
        </div>
      ))}
      <p className="verify-save-help">
        Answer or explicitly skip every box before saving. These answers do not
        set whole-image counts or location anchors.
      </p>
    </fieldset>
  );
}
