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
  activeRegionId,
  onSelectRegion,
}: {
  frame: VerificationBundle["frames"][number];
  value: VerificationLabels["regionAnswers"];
  disabled: boolean;
  onChange: (answers: NonNullable<VerificationLabels["regionAnswers"]>) => void;
  activeRegionId: string;
  onSelectRegion: (id: string) => void;
}) {
  return (
    <>
      <div
        className="verify-region-targets"
        role="group"
        aria-label="Choose review target"
      >
        {frame.regionReview?.regions.map((r, i) => (
          <button
            type="button"
            key={r.id}
            aria-pressed={r.id === activeRegionId}
            onClick={() => onSelectRegion(r.id)}
          >
            Target {i + 1} ·{" "}
            {value?.some((a) => a.regionId === r.id)
              ? "Answered"
              : "Unanswered"}
          </button>
        ))}
      </div>
      <fieldset className="verify-form" disabled={disabled}>
        <legend>Is this a minion?</legend>
        <p>
          Classify only the object at the bright arrow and circle. The dashed
          box is context; several minions in the box is fine. Choose unsure only
          if the marker does not identify one object clearly.
        </p>
        {frame.regionReview?.regions.map((region, i) =>
          region.id !== activeRegionId ? null : (
            <div
              key={region.id}
              className="verify-region-answers"
              role="group"
              aria-label={`Region ${i + 1}`}
            >
              <strong>Target {i + 1} · the object at the arrow tip</strong>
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
          ),
        )}
        <p className="verify-save-help">
          Answer or explicitly skip every target before saving. These answers do
          not set whole-image counts or location anchors.
        </p>
      </fieldset>
    </>
  );
}
