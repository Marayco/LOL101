import { Fragment } from "react";
import {
  chooseRegionClassification,
  chooseRegionDetail,
  regionClassificationChoices,
  regionDetailGroup,
} from "../../shared/region-answer";
import type {
  VerificationBundle,
  VerificationLabels,
} from "../../shared/verification";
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
        {frame.regionReview?.regions.map((region, i) => {
          if (region.id !== activeRegionId) return null;
          const answer = value?.find((a) => a.regionId === region.id),
            details = answer && regionDetailGroup(answer.classification);
          return (
            <Fragment key={region.id}>
              <div
                className="verify-region-answers"
                role="group"
                aria-label={`Region ${i + 1}`}
              >
                <strong>Target {i + 1} · the object at the arrow tip</strong>
                {regionClassificationChoices.map(([classification, label]) => (
                  <button
                    type="button"
                    key={classification}
                    aria-pressed={answer?.classification === classification}
                    onClick={() =>
                      onChange(
                        chooseRegionClassification(
                          value,
                          region.id,
                          classification,
                        ),
                      )
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
              {details && (
                <div
                  className="verify-region-answers verify-region-details"
                  role="group"
                  aria-label={`Target ${i + 1} optional detail`}
                >
                  <strong>{details.question} (optional)</strong>
                  <p>
                    {answer?.classification === "friendly_minion" ||
                    answer?.classification === "enemy_minion"
                      ? "Choose only from the pointed unit's visible appearance. Use type unclear or keep the general answer when it is hidden or too small."
                      : "Choose a detail if it fits, or keep the general answer."}
                  </p>
                  {details.choices.map(([detail, label]) => (
                    <button
                      type="button"
                      key={detail}
                      aria-pressed={answer?.detail === detail}
                      onClick={() =>
                        onChange(chooseRegionDetail(value, region.id, detail))
                      }
                    >
                      {label}
                    </button>
                  ))}
                  <button
                    type="button"
                    aria-pressed={!answer?.detail}
                    onClick={() =>
                      onChange(chooseRegionDetail(value, region.id))
                    }
                  >
                    Keep general answer
                  </button>
                </div>
              )}
            </Fragment>
          );
        })}
        <p className="verify-save-help">
          Answer or explicitly skip every target before saving. These answers do
          not set whole-image counts or location anchors.
        </p>
      </fieldset>
    </>
  );
}
