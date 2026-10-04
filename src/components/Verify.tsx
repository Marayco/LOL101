import { useEffect, useState } from "react";
import {
  annotate,
  latestAnnotation,
  unknownLabels,
  mergeReview,
  verificationBundleSchema,
  verifyMedia,
  type VerificationBundle,
  type VerificationLabels,
} from "../../shared/verification";
import "./Verify.css";
import {
  readVerification,
  listVerifications,
  storeVerification,
} from "../../shared/verification-store";
const key = "101-verification-v1";
export function Verify() {
  const [bundle, setBundle] = useState<VerificationBundle>();
  const [index, setIndex] = useState(0);
  const [labels, setLabels] = useState(unknownLabels);
  const [notice, setNotice] = useState(
    "Import a Mac verification JSON to start reviewing.",
  );
  const [savedReviews, setSavedReviews] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  async function load(value: unknown, resume = false) {
    try {
      let next = await verifyMedia(verificationBundleSchema.parse(value));
      const previous = await readVerification(next.id);
      if (previous)
        next = mergeReview(verificationBundleSchema.parse(previous), next);
      await storeVerification(next);
      setSavedReviews(await listVerifications());
      setBundle(next);
      const i = resume
        ? Math.min(
            next.frames.length - 1,
            Math.max(0, Number(localStorage.getItem(key + "-cursor")) || 0),
          )
        : 0;
      localStorage.setItem(key + "-cursor", String(i));
      setIndex(i);
      setLabels(
        latestAnnotation(next, next.frames[i].id)?.labels ?? unknownLabels(),
      );
      setDirty(false);
      setNotice(
        resume
          ? "Saved review resumed."
          : "Frames loaded. Human labels remain separate from predictions.",
      );
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not load review.");
    }
  }
  useEffect(() => {
    void readVerification()
      .then((saved) => {
        if (saved) return load(saved, true);
        return listVerifications().then(setSavedReviews);
      })
      .catch((e) =>
        setNotice(
          `Saved review unavailable: ${e.message}. Import an export or load the Mac sample.`,
        ),
      );
  }, []);
  const frame = bundle?.frames[index];
  function edit(update: Partial<VerificationLabels>) {
    setLabels((v) => ({ ...v, ...update }));
    setDirty(true);
  }
  async function save() {
    if (!bundle || !frame) return;
    try {
      const next = annotate(bundle, frame.id, labels);
      await storeVerification(next);
      localStorage.setItem(key + "-cursor", String(index));
      setBundle(next);
      setDirty(false);
      setNotice(
        "Saved locally. Export a portable backup to move this review to another computer.",
      );
    } catch (e) {
      setNotice(
        e instanceof DOMException
          ? "Local storage is full or unavailable. Export this review to preserve your labels."
          : String(e),
      );
    }
  }
  function navigate(i: number) {
    if (!bundle || i < 0 || i >= bundle.frames.length || dirty) return;
    setIndex(i);
    setLabels(
      latestAnnotation(bundle, bundle.frames[i].id)?.labels ?? unknownLabels(),
    );
    localStorage.setItem(key + "-cursor", String(i));
  }
  function exportReview() {
    if (!bundle || !frame) return;
    const value = dirty ? annotate(bundle, frame.id, labels) : bundle;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `101-verify-${value.id}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice(
      "Portable export includes screenshots, clips, provenance and label revisions. No training was started.",
    );
  }
  return (
    <section className="verify-page" aria-label="Verify perception">
      <p>
        Correct what Vex sees in recorded Mac tests. Labels prepare a dataset;
        saving never trains or deploys a model.
      </p>
      <div className="verify-tools">
        <label className="secondary">
          Import review JSON
          <input
            aria-label="Import review JSON"
            type="file"
            accept=".json,application/json"
            disabled={dirty}
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              if (f.size > 25_000_000) {
                setNotice("Review is too large (25 MB limit).");
                return;
              }
              try {
                await load(JSON.parse(await f.text()));
              } catch {
                setNotice("Invalid review JSON.");
              }
              e.target.value = "";
            }}
          />
        </label>
        {savedReviews.length > 0 && (
          <label>
            Saved reviews
            <select
              aria-label="Saved reviews"
              disabled={dirty}
              value={bundle?.id ?? ""}
              onChange={(e) => {
                const id = e.target.value;
                if (id) void readVerification(id).then((v) => load(v));
              }}
            >
              <option value="">Choose review</option>
              {savedReviews.map((id) => (
                <option key={id}>{id}</option>
              ))}
            </select>
          </label>
        )}
        <button className="secondary" disabled={!bundle} onClick={exportReview}>
          Export portable review
        </button>
      </div>
      <p role="status">{notice}</p>
      {bundle && frame && (
        <>
          <div className="verify-tools">
            <button
              className="secondary"
              disabled={index === 0 || dirty}
              onClick={() => navigate(index - 1)}
            >
              Previous frame
            </button>
            <strong>
              Frame {index + 1} of {bundle.frames.length} ·{" "}
              {new Set(bundle.annotations.map((a) => a.frame)).size} reviewed
            </strong>
            <button
              className="secondary"
              disabled={index === bundle.frames.length - 1 || dirty}
              onClick={() => navigate(index + 1)}
            >
              Next frame
            </button>
          </div>
          <div className="verify-layout">
            <div className="verify-evidence">
              <img
                src={frame.image}
                alt={`Mac test ${frame.provenance.session}, frame ${frame.provenance.frameId}`}
              />
              <p>{frame.provenance.description}</p>
              {frame.clip && (
                <>
                  <video
                    key={frame.id}
                    src={frame.clip.video}
                    controls
                    preload="metadata"
                    aria-label="Sampled gameplay clip"
                  />
                  <p>
                    Sampled clip: presentation time is compressed. Actual game
                    time {frame.clip.samples[0].gameTime.toFixed(2)}–
                    {frame.clip.samples.at(-1)!.gameTime.toFixed(2)}s; gaps
                    remain. Label only visible evidence.
                  </p>
                </>
              )}
              <details>
                <summary>Exact source provenance</summary>
                <pre>{JSON.stringify(frame.provenance, null, 2)}</pre>
              </details>
              <details>
                <summary>
                  Recorded predictions (separate from your labels)
                </summary>
                <pre>
                  {JSON.stringify(
                    frame.predictions ?? { status: "not retained" },
                    null,
                    2,
                  )}
                </pre>
              </details>
            </div>
            <div className="verify-labels">
              <h2>Visible minions</h2>
              <p>
                Affiliation is relative to Vex. Count visible, identifiable
                minions, including units whose bars are hidden. Display color
                alone does not establish its team.
              </p>
              {(["ally", "enemy", "unassigned"] as const).map((team) => (
                <fieldset key={team}>
                  <legend>
                    {team === "ally"
                      ? "Allied to Vex"
                      : team === "enemy"
                        ? "Enemy to Vex"
                        : "Affiliation unknown"}
                  </legend>
                  <label>
                    Count certainty
                    <select
                      aria-label={`${team} count certainty`}
                      value={labels.minions[team].certainty}
                      onChange={(e) =>
                        edit({
                          minions: {
                            ...labels.minions,
                            [team]: {
                              ...labels.minions[team],
                              certainty: e.target.value,
                              value: e.target.value === "counted" ? 0 : null,
                            },
                          },
                        })
                      }
                    >
                      <option value="unknown">Unknown</option>
                      <option value="ambiguous">Ambiguous / occluded</option>
                      <option value="counted">Explicit count</option>
                    </select>
                  </label>
                  <label>
                    Count
                    <input
                      aria-label={`${team} minion count`}
                      type="number"
                      min="0"
                      max="40"
                      disabled={labels.minions[team].certainty !== "counted"}
                      value={labels.minions[team].value ?? ""}
                      onChange={(e) =>
                        edit({
                          minions: {
                            ...labels.minions,
                            [team]: {
                              ...labels.minions[team],
                              value:
                                e.target.value === ""
                                  ? null
                                  : Number(e.target.value),
                            },
                          },
                        })
                      }
                    />
                  </label>
                  <label>
                    Observed bar color
                    <select
                      aria-label={`${team} display color`}
                      value={labels.minions[team].color}
                      onChange={(e) =>
                        edit({
                          minions: {
                            ...labels.minions,
                            [team]: {
                              ...labels.minions[team],
                              color: e.target.value,
                            },
                          },
                        })
                      }
                    >
                      {["unknown", "blue", "red", "mixed", "other"].map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </label>
                </fieldset>
              ))}
              <label>
                Garen visible
                <select
                  aria-label="Garen visible"
                  value={labels.garen}
                  onChange={(e) =>
                    edit({
                      garen: e.target.value as VerificationLabels["garen"],
                    })
                  }
                >
                  {["unknown", "ambiguous", "visible", "absent"].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
              <h2>Vex ability use in clip</h2>
              <p>
                {frame.clip
                  ? "A key press or animation fragment is not proof. Use unknown when uncertain. “Not observed” describes this sampled clip only."
                  : "A still cannot establish ability use. Keep these unknown or ambiguous."}
              </p>
              <div className="verify-abilities">
                {(["Q", "W", "E", "R"] as const).map((k) => (
                  <label key={k}>
                    {k}
                    <select
                      aria-label={`${k} ability use`}
                      value={labels.abilities[k]}
                      onChange={(e) =>
                        edit({
                          abilities: {
                            ...labels.abilities,
                            [k]: e.target.value,
                          },
                        })
                      }
                    >
                      {[
                        "unknown",
                        "ambiguous",
                        ...(frame.clip ? ["observed", "not_observed"] : []),
                      ].map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              <label>
                Review notes
                <textarea
                  aria-label="Review notes"
                  maxLength={2000}
                  value={labels.notes}
                  onChange={(e) => edit({ notes: e.target.value })}
                />
              </label>
              <p>
                {dirty
                  ? "Unsaved changes. Save or discard before moving to another frame."
                  : `Saved revision ${latestAnnotation(bundle, frame.id)?.revision ?? 0}`}
              </p>
              <div className="verify-tools">
                <button className="primary" onClick={() => void save()}>
                  Save labels
                </button>
                <button
                  className="secondary"
                  disabled={!dirty}
                  onClick={() => {
                    setLabels(
                      latestAnnotation(bundle, frame.id)?.labels ??
                        unknownLabels(),
                    );
                    setDirty(false);
                  }}
                >
                  Discard changes
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
