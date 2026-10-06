import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { imagePoint } from "../../shared/verification-geometry";
import { regionTarget } from "../../shared/region-target";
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
  activeRegionId,
}: {
  frame: VerificationBundle["frames"][number];
  value?: Localization;
  disabled: boolean;
  onChange: (value: Localization | undefined) => void;
  activeRegionId?: string;
}) {
  const image = useRef<HTMLImageElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const zoomValue = useRef(1);
  const scroll = useRef<
    | { x: number; y: number; clientX: number; clientY: number }
    | "fit"
    | undefined
  >(undefined);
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
    if (scroll.current && viewport.current && image.current) {
      const v = viewport.current,
        pending = scroll.current;
      if (pending === "fit") {
        v.scrollLeft = 0;
        v.scrollTop = 0;
      } else {
        const rect = image.current.getBoundingClientRect();
        v.scrollLeft += rect.left + pending.x * rect.width - pending.clientX;
        v.scrollTop += rect.top + pending.y * rect.height - pending.clientY;
      }
      scroll.current = undefined;
    }
  }, [zoom]);
  function fit() {
    if (viewport.current) {
      viewport.current.scrollLeft = 0;
      viewport.current.scrollTop = 0;
    }
    scroll.current = "fit";
    zoomValue.current = 1;
    setZoom(1);
  }
  const [dimensions, setDimensions] = useState<{
    width: number;
    height: number;
  }>();
  useEffect(() => {
    const v = viewport.current;
    if (!v || !dimensions) return;
    function wheel(e: WheelEvent) {
      const rect = image.current?.getBoundingClientRect();
      if (!rect || !rect.width || !rect.height || !Number.isFinite(e.deltaY))
        return;
      if (
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
      )
        return;
      e.preventDefault();
      const delta =
        e.deltaY *
        (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? v!.clientHeight : 1);
      const next = Math.max(
        1,
        Math.min(4, zoomValue.current * Math.exp(-delta * 0.002)),
      );
      if (next === zoomValue.current) return;
      zoomValue.current = next;
      drag.current = undefined;
      suppressClick.current = true;
      scroll.current =
        next === 1
          ? "fit"
          : {
              x: (e.clientX - rect.left) / rect.width,
              y: (e.clientY - rect.top) / rect.height,
              clientX: e.clientX,
              clientY: e.clientY,
            };
      setZoom(next);
    }
    // React wheel handlers are passive; this listener keeps image zoom from
    // also scrolling the page and handles mouse wheels/trackpads alike.
    v.addEventListener("wheel", wheel, { passive: false });
    return () => v.removeEventListener("wheel", wheel);
  }, [dimensions]);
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
        <span>Scroll to zoom · Drag to pan</span>
        <span role="status" aria-live="polite">
          {Math.round(zoom * 100)}%
        </span>
        <button type="button" onClick={fit}>
          Fit image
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
            pan: zoom > 1,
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
          suppressClick.current = d.moved;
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
                touchAction: "none",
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
                frame.regionReview || zoom > 1
                  ? "default"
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
              data-image-sha256={frame.regionReview.imageSha256}
            >
              {frame.regionReview.regions.map((r, i) => {
                const x = r.x * 1000,
                  y = r.y * 1000,
                  w = r.width * 1000,
                  h = r.height * 1000;
                const target = regionTarget(r);
                const active =
                  r.id ===
                  (activeRegionId ?? frame.regionReview!.regions[0].id);
                const startY = target.startY * 1000;
                const endY = target.y * 1000;
                const direction = endY > startY ? -1 : 1;
                return (
                  <g
                    key={r.id}
                    data-region-id={r.id}
                    data-active={active}
                    opacity={active ? 1 : 0.35}
                  >
                    <rect
                      x={x}
                      y={y}
                      width={w}
                      height={h}
                      strokeDasharray="5 5"
                    />
                    {active && (
                      <>
                        <path
                          d={`M ${x + w / 2} ${startY} L ${x + w / 2} ${endY} M ${x + w / 2 - 8} ${endY + direction * 12} L ${x + w / 2} ${endY} L ${x + w / 2 + 8} ${endY + direction * 12}`}
                        />
                        <circle
                          className="verify-region-target"
                          cx={target.x * 1000}
                          cy={endY}
                          r="6"
                        />
                      </>
                    )}
                    <text
                      x={x + w / 2 + 12}
                      y={startY}
                      fill="white"
                      stroke="black"
                      strokeWidth="2"
                      paintOrder="stroke"
                    >
                      {active ? `Target ${i + 1}` : i + 1}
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
