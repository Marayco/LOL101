import { useRef, useState } from "react";
import { imagePoint } from "../../shared/verification-geometry";
import type {
  Localization,
  VerificationBundle,
} from "../../shared/verification";
type Point = Localization["points"][number];
const targets = {
  garen: "Garen",
  ally_minion: "Friendly minion",
  enemy_minion: "Enemy minion",
};
const anchors = {
  body_center: "Body center",
  health_bar_center: "Health bar center",
  nameplate_center: "Nameplate center",
};
export function VerifyPoints({
  frame,
  value,
  disabled,
  onChange,
}: {
  frame: VerificationBundle["frames"][number];
  value?: Localization;
  disabled: boolean;
  onChange: (value: Localization | undefined) => void;
}) {
  const image = useRef<HTMLImageElement>(null);
  const [dimensions, setDimensions] = useState<{
    width: number;
    height: number;
  }>();
  const [target, setTarget] = useState<Point["target"]>("garen");
  const [anchor, setAnchor] = useState<Point["anchor"]>("body_center");
  const [marking, setMarking] = useState(false);
  const [showMarks, setShowMarks] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [undo, setUndo] = useState<(Localization | undefined)[]>([]);
  const [notice, setNotice] = useState("");
  const points = value?.points ?? [];
  function change(next: Localization | undefined) {
    if (disabled) return;
    setUndo((previous) => [...previous.slice(-49), value]);
    onChange(next);
    setNotice("");
  }
  function place(clientX: number, clientY: number) {
    if (disabled || !marking || !dimensions || !image.current) return;
    const position = imagePoint(
      clientX,
      clientY,
      image.current.getBoundingClientRect(),
      dimensions.width,
      dimensions.height,
    );
    if (!position) return;
    const old = points.find((p) => p.id === selected);
    const kind = old?.target ?? target,
      semantic = old?.anchor ?? anchor;
    if (
      !old &&
      points.filter((p) => p.target === kind && p.anchor === semantic).length >=
        (kind === "garen" ? 1 : 40)
    ) {
      setNotice("Select an existing mark to move it, or remove it first.");
      return;
    }
    const point = {
      ...position,
      id: old?.id ?? crypto.randomUUID(),
      target: kind,
      anchor: semantic,
    };
    change({
      schema: 1,
      coordinateSpace: "normalized_original_image",
      coverage: "partial",
      ...dimensions,
      points: old
        ? points.map((p) => (p.id === old.id ? point : p))
        : [...points, point],
    });
    setSelected(undefined);
  }
  return (
    <>
      <div
        className="verify-point-image"
        style={
          dimensions
            ? {
                maxWidth: `min(100%, ${(60 * dimensions.width) / dimensions.height}vh)`,
              }
            : undefined
        }
      >
        <img
          ref={image}
          src={frame.image}
          alt={`Mac test ${frame.provenance.session}, frame ${frame.provenance.frameId}`}
          onLoad={(e) =>
            setDimensions({
              width: e.currentTarget.naturalWidth,
              height: e.currentTarget.naturalHeight,
            })
          }
          onClick={(e) => place(e.clientX, e.clientY)}
          style={{ cursor: marking && !disabled ? "crosshair" : undefined }}
        />
        {points.map((p, i) => (
          <button
            key={p.id}
            type="button"
            className={`verify-point ${p.target} ${selected === p.id ? "selected" : ""}`}
            style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}
            disabled={disabled}
            hidden={!showMarks}
            title={`${targets[p.target]} · ${anchors[p.anchor]} · mark ${i + 1}`}
            aria-label={`Select mark ${i + 1}: ${targets[p.target]}, ${anchors[p.anchor]}`}
            onClick={() => {
              setSelected(p.id);
              setTarget(p.target);
              setAnchor(p.anchor);
              setMarking(true);
            }}
          >
            <span className="verify-point-tooltip">
              {targets[p.target]} · {i + 1}
            </span>
          </button>
        ))}
      </div>
      <details className="verify-point-controls">
        <summary>Optional location examples · {points.length} marks</summary>
        <div className="verify-point-toolbar">
          <div
            className="verify-point-modes"
            role="group"
            aria-label="Object to mark"
          >
            {Object.entries(targets).map(([id, label]) => (
              <button
                type="button"
                key={id}
                className={id}
                aria-label={`Mark ${label}`}
                aria-pressed={target === id && marking && !selected}
                disabled={disabled || !dimensions}
                onClick={() => {
                  setTarget(id as Point["target"]);
                  if (id !== "garen" && anchor === "nameplate_center")
                    setAnchor("body_center");
                  setSelected(undefined);
                  setMarking(true);
                  setShowMarks(true);
                  setShowMarks(true);
                }}
              >
                {id === "garen"
                  ? "Garen"
                  : id === "ally_minion"
                    ? "Friendly minion"
                    : "Enemy minion"}
              </button>
            ))}
          </div>
          <details className="verify-anchor-choice">
            <summary>Anchor: {anchors[anchor]}</summary>
            <label>
              Alternate anchor{" "}
              <select
                aria-label="Anchor"
                disabled={disabled || !!selected}
                value={anchor}
                onChange={(e) => setAnchor(e.target.value as Point["anchor"])}
              >
                {selected &&
                  target !== "garen" &&
                  anchor === "nameplate_center" && (
                    <option value="nameplate_center" disabled>
                      Legacy nameplate (saved)
                    </option>
                  )}
                {Object.entries(anchors)
                  .filter(
                    ([id]) => target === "garen" || id !== "nameplate_center",
                  )
                  .map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
              </select>
            </label>
          </details>
          <button
            type="button"
            disabled={disabled || !undo.length}
            onClick={() => {
              onChange(undo[undo.length - 1]);
              setUndo(undo.slice(0, -1));
              setSelected(undefined);
            }}
          >
            Undo mark edit
          </button>
          {points.length > 0 && (
            <button
              type="button"
              aria-pressed={showMarks}
              onClick={() => {
                setShowMarks(!showMarks);
                if (showMarks) {
                  setMarking(false);
                  setSelected(undefined);
                }
              }}
            >
              {showMarks ? "Hide marks" : `Show ${points.length} marks`}
            </button>
          )}
          {marking && (
            <button
              type="button"
              onClick={() => {
                setMarking(false);
                setSelected(undefined);
              }}
            >
              Pause marks
            </button>
          )}
        </div>
        <p className="verify-point-hint">
          {selected
            ? `Move ${targets[target]} · ${anchors[anchor]} by clicking its new location.`
            : marking
              ? `Click the center of the ${anchor === "body_center" ? "visible body" : anchor === "health_bar_center" ? "health bar" : "nameplate text"}.`
              : "Choose an object to mark a few useful examples."}{" "}
          Skip detailed marks when they aren’t useful; unmarked objects are not
          absent. If the body is hidden, choose a health-bar anchor or skip.
        </p>
        {selected && (
          <>
            <p>
              Click the image to move the selected mark, or remove it. Its
              object and anchor stay the same.
            </p>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                if (value)
                  change({
                    ...value,
                    points: points.filter((p) => p.id !== selected),
                  });
                setSelected(undefined);
              }}
            >
              Remove selected mark
            </button>
            <button type="button" onClick={() => setSelected(undefined)}>
              Cancel move
            </button>
          </>
        )}
        <p role="status">{notice}</p>
        <details className="verify-point-list">
          <summary>Marks · {points.length}</summary>
          <ol>
            {points.map((p, i) => (
              <li key={p.id}>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    setSelected(p.id);
                    setTarget(p.target);
                    setAnchor(p.anchor);
                    setMarking(true);
                    setShowMarks(true);
                  }}
                >
                  Edit mark {i + 1}: {targets[p.target]} · {anchors[p.anchor]}
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`Remove mark ${i + 1}`}
                  onClick={() => {
                    if (value)
                      change({
                        ...value,
                        points: points.filter((q) => q.id !== p.id),
                      });
                    setSelected(undefined);
                  }}
                >
                  Remove
                </button>
              </li>
            ))}
          </ol>
        </details>
        <details className="verify-point-help">
          <summary>Anchor guide</summary>
          <p>
            Body = center of the visible body. Health bar = center of the bar.
            Nameplate = center of the text. These are points, not boxes.
            Different anchors can describe one object; never add them together
            as a count.
          </p>
        </details>
      </details>
    </>
  );
}
