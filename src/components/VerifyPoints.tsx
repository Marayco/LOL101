import { useLayoutEffect, useRef, useState } from "react";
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
  const viewport = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState(false);
  const scroll = useRef<{ left: number; top: number } | undefined>(undefined);
  const drag = useRef<
    | {
        id: number;
        x: number;
        y: number;
        left: number;
        top: number;
        pan: boolean;
        moved: boolean;
      }
    | undefined
  >(undefined);
  const suppressClick = useRef(false);
  useLayoutEffect(() => {
    if (scroll.current && viewport.current) {
      viewport.current.scrollLeft = scroll.current.left;
      viewport.current.scrollTop = scroll.current.top;
      scroll.current = undefined;
    }
  }, [zoom]);
  function magnify(next: number) {
    next = Math.max(1, Math.min(4, next));
    const v = viewport.current;
    if (v)
      scroll.current =
        next === 1
          ? { left: 0, top: 0 }
          : {
              left:
                ((v.scrollLeft + v.clientWidth / 2) * next) / zoom -
                v.clientWidth / 2,
              top:
                ((v.scrollTop + v.clientHeight / 2) * next) / zoom -
                v.clientHeight / 2,
            };
    if (next === 1) setPan(false);
    setZoom(next);
  }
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
        className="verify-zoom-controls"
        role="group"
        aria-label="Image zoom"
      >
        <button
          type="button"
          onClick={() => magnify(zoom / 1.5)}
          disabled={zoom <= 1}
        >
          Zoom out
        </button>
        <span role="status" aria-live="polite">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          onClick={() => magnify(zoom * 1.5)}
          disabled={zoom >= 4 || !dimensions}
        >
          Zoom in
        </button>
        <button type="button" onClick={() => magnify(1)}>
          Fit image
        </button>
        <button
          type="button"
          aria-pressed={pan}
          disabled={zoom === 1}
          onClick={() => setPan(!pan)}
        >
          Pan image
        </button>
      </div>
      <div
        ref={viewport}
        className="verify-image-viewport"
        tabIndex={0}
        role="region"
        aria-label="Review image; arrow keys pan when zoomed"
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || zoom === 1) return;
          const delta = {
            ArrowLeft: [-40, 0],
            ArrowRight: [40, 0],
            ArrowUp: [0, -40],
            ArrowDown: [0, 40],
          }[e.key];
          if (delta) {
            e.preventDefault();
            e.currentTarget.scrollBy(delta[0], delta[1]);
          }
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || e.target !== image.current) return;
          const v = e.currentTarget;
          drag.current = {
            id: e.pointerId,
            x: e.clientX,
            y: e.clientY,
            left: v.scrollLeft,
            top: v.scrollTop,
            pan: zoom > 1 && (pan || !marking || disabled),
            moved: false,
          };
          suppressClick.current = false;
          v.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          const dx = e.clientX - d.x,
            dy = e.clientY - d.y;
          if (Math.hypot(dx, dy) > 5) d.moved = true;
          if (d.pan && d.moved) {
            e.currentTarget.scrollLeft = d.left - dx;
            e.currentTarget.scrollTop = d.top - dy;
          }
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          suppressClick.current = d.pan || d.moved;
          drag.current = undefined;
          e.currentTarget.releasePointerCapture(e.pointerId);
          if (!suppressClick.current) place(e.clientX, e.clientY);
        }}
        onPointerCancel={() => {
          drag.current = undefined;
          suppressClick.current = true;
        }}
        style={
          dimensions
            ? {
                maxWidth: `min(100%, ${(56 * dimensions.width) / dimensions.height}vh)`,
                aspectRatio: `${dimensions.width} / ${dimensions.height}`,
                touchAction:
                  zoom > 1 && (pan || !marking || disabled) ? "none" : "auto",
              }
            : undefined
        }
      >
        <div className="verify-point-image" style={{ width: `${zoom * 100}%` }}>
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
            draggable={false}
            style={{
              cursor:
                zoom > 1 && (pan || !marking || disabled)
                  ? "grab"
                  : marking && !disabled
                    ? "crosshair"
                    : undefined,
            }}
          />
          {frame.regionReview && (
            <svg
              className="verify-region-overlay"
              viewBox="0 0 1000 1000"
              preserveAspectRatio="none"
              aria-label="Selected candidate regions"
            >
              {frame.regionReview.regions.map((r, i) => {
                const x = r.x * 1000,
                  y = r.y * 1000,
                  w = r.width * 1000,
                  h = r.height * 1000;
                const startY = y >= 50 ? y - 40 : y + h + 40;
                const endY = y >= 50 ? y : y + h;
                const direction = endY > startY ? -1 : 1;
                return (
                  <g key={r.id} data-region-id={r.id}>
                    <rect x={x} y={y} width={w} height={h} />
                    <path
                      d={`M ${x + w / 2} ${startY} L ${x + w / 2} ${endY} M ${x + w / 2 - 8} ${endY + direction * 12} L ${x + w / 2} ${endY} L ${x + w / 2 + 8} ${endY + direction * 12}`}
                    />
                    <text
                      x={x + w / 2 + 12}
                      y={startY}
                      fill="white"
                      stroke="black"
                      strokeWidth="2"
                      paintOrder="stroke"
                    >
                      {i + 1}
                    </text>
                  </g>
                );
              })}
            </svg>
          )}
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
                setPan(false);
              }}
            >
              <span className="verify-point-tooltip">
                {targets[p.target]} · {i + 1}
              </span>
            </button>
          ))}
        </div>
      </div>
      {!frame.regionReview && (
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
                    setPan(false);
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
            Skip detailed marks when they aren’t useful; unmarked objects are
            not absent. If the body is hidden, choose a health-bar anchor or
            skip.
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
                      setPan(false);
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
      )}
    </>
  );
}
