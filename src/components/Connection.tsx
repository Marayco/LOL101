import { useState, useEffect } from "react";
import { Check, Wifi, X, Server } from "lucide-react";
import type { PracticeController, PracticeState } from "../domain/practice";
import { Dialog } from "./Dialog";
import { BotProgress } from "./BotProgress";
export function ConnectionStrip({ state }: { state: PracticeState }) {
  const c = state.connection,
    h = c.host;
  const items = [
    ["Host", c.reachable],
    ["League", c.reachable && h?.league.connected],
    ["Vex", c.reachable && h?.league.vexAvailable],
    [
      "Host ready",
      c.reachable &&
        (h?.ready ||
          (h?.session?.hostReady &&
            h.available &&
            !h.recoveryRequired &&
            h.league.connected)),
    ],
  ] as const;
  return (
    <div className="host-status-strip" aria-label="Host connection status">
      {items.map(([name, ready]) => (
        <span className={ready ? "connected" : ""} key={name}>
          {ready ? <Check size={13} /> : <X size={13} />}
          <b>{name}</b>
          {ready
            ? name === "Host"
              ? "Reachable"
              : name === "Vex"
                ? "Available"
                : name === "Host ready"
                  ? "Confirmed"
                  : "Connected"
            : name === "Vex"
              ? "Unavailable"
              : name === "Host ready"
                ? "Not ready"
                : "Disconnected"}
        </span>
      ))}
    </div>
  );
}
export function ConnectionDialog({
  state,
  controller,
  onClose,
}: {
  state: PracticeState;
  controller: PracticeController;
  onClose: () => void;
}) {
  const [code, setCode] = useState("");
  const [changeHost, setChangeHost] = useState(false);
  const c = state.connection;
  return (
    <Dialog title={`${c.role} connection`} onClose={onClose}>
      <div className="connection-dialog">
        {c.hostUrl && (
          <p className="host-address">
            <Server size={16} />
            {c.hostUrl}
          </p>
        )}
        <ConnectionStrip state={state} />
        {(c.error || state.notice) && (
          <p className="connection-error" role="alert">
            {state.notice ?? c.error}
          </p>
        )}
        {c.host?.league.error && (
          <p className="connection-error">{c.host.league.error}</p>
        )}
        {c.role === "Player" && c.paired && !changeHost && (
          <>
            <p className="manual-steps">
              This PC reconnects to its trusted Mac automatically.
            </p>
            <button className="text-button" onClick={() => setChangeHost(true)}>
              Pair a different host
            </button>
            {state.phase === "setup" && (
              <button
                className="text-button"
                onClick={() => void controller.unpair()}
              >
                Unpair
              </button>
            )}
          </>
        )}
        {c.role === "Player" &&
          !c.paired &&
          c.automaticPairing &&
          !changeHost && (
            <>
              <p className="manual-steps">
                Connecting to your Mac automatically through private GitHub
                access.
              </p>
              <button
                className="text-button"
                onClick={() => setChangeHost(true)}
              >
                Manual connection
              </button>
            </>
          )}
        {c.role === "Player" &&
          ((!c.paired && !c.automaticPairing) || changeHost) && (
            <>
              <label htmlFor="pairing-code">Mac pairing code</label>
              <textarea
                id="pairing-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="101pair-…"
                spellCheck={false}
              />
              <button
                className="primary full"
                disabled={!code.trim() || state.pending}
                onClick={() =>
                  void controller.pair(code.trim()).then(() => {
                    setCode("");
                    setChangeHost(false);
                  })
                }
              >
                <Wifi size={17} />
                Pair with host
              </button>
              {c.paired && state.phase === "setup" && (
                <button
                  className="text-button"
                  onClick={() => void controller.unpair()}
                >
                  Unpair
                </button>
              )}
            </>
          )}
      </div>
    </Dialog>
  );
}
export function HostRoom({
  state,
  controller,
}: {
  state: PracticeState;
  controller: PracticeController;
}) {
  const h = state.connection.host,
    s = h?.session;
  const bot = h?.league.gameplay;
  return (
    <section className="host-room config-body">
      <div className="section-heading">
        <h2>
          <Server size={18} />
          Bot Host
        </h2>
        <span className="tag lime">
          {h?.mode === "demo" ? "SIMULATED" : "LIVE"}
        </span>
      </div>
      {h?.league.error && <p className="connection-error">{h.league.error}</p>}
      <p className="manual-steps">
        {h?.playerConnected ? "Player app connected" : "Waiting for Player app"}
      </p>
      <div className="host-actions">
        <button
          className="secondary"
          disabled={
            state.pending || !h?.league.connected || !h?.league.vexAvailable
          }
          onClick={() => void controller.setAvailable(!h?.available)}
        >
          {h?.available ? "Pause host" : "Resume host"}
        </button>
        {h?.mode === "demo" && (
          <button
            className="secondary"
            onClick={() => void controller.demoConnection(!h.league.connected)}
          >
            {h.league.connected
              ? "Disconnect League (demo)"
              : "Reconnect League (demo)"}
          </button>
        )}
        {h?.recoveryRequired && (
          <button
            className="secondary"
            onClick={() => void controller.recovery()}
          >
            Confirm League idle & recover
          </button>
        )}
      </div>
      <dl className="lobby-details">
        <div>
          <dt>League state</dt>
          <dd>{h?.league.phase ?? "Disconnected"}</dd>
        </div>
        <div>
          <dt>Capacity</dt>
          <dd>1 session</dd>
        </div>
        <div>
          <dt>Host acceptance</dt>
          <dd>Automatic</dd>
        </div>
        <div>
          <dt>Vex controller</dt>
          <dd>
            {h?.mode === "demo"
              ? "Simulated"
              : (bot?.phase.replaceAll("_", " ") ?? "Starting")}
          </dd>
        </div>
      </dl>
      {h?.mode === "live" && bot && (
        <div className="bot-monitor">
          <p
            className={bot.errorCode ? "connection-error" : "manual-steps"}
            role={bot.errorCode ? "alert" : "status"}
          >
            {bot.detail}
            {bot.errorCode ? ` · ${bot.errorCode}` : ""}
          </p>
          {bot.health !== undefined && (
            <p className="manual-steps">
              HP {bot.health}% · Mana {bot.mana}% · CS {bot.cs ?? "?"} · Gold{" "}
              {bot.gold}
            </p>
          )}
          {!!bot.items?.length && (
            <p className="manual-steps">{bot.items.join(" · ")}</p>
          )}
          {bot.captureFps !== undefined && (
            <p className="manual-steps">
              Capture {bot.captureFps} FPS · Perception {bot.perceptionFps ?? 0}{" "}
              FPS
            </p>
          )}
          {bot.passive && (
            <p className="manual-steps">
              Fear{" "}
              {bot.passive.doom === "ready"
                ? "ready"
                : bot.passive.doom === "cooling_down"
                  ? `${Math.round((bot.passive.charge ?? 0) * 100)}% charged`
                  : "unknown"}
            </p>
          )}
          {bot.shadow && (
            <div
              className="shadow-monitor"
              aria-label="Baseline 001 shadow experiment"
            >
              <p className="manual-steps">
                Baseline 001 · <strong>Shadow only</strong> ·{" "}
                {bot.shadow.loaded
                  ? "Loaded"
                  : bot.shadow.phase === "disabled"
                    ? "Disabled"
                    : "Not loaded"}
              </p>
              <p className="manual-steps" role="status">
                {bot.shadow.guard.replaceAll("_", " ")}
                {bot.shadow.action && (
                  <>
                    {" "}
                    · Proposed {bot.shadow.action}
                    {bot.shadow.point &&
                      ` (${bot.shadow.point.map((n) => Math.round(n * 100)).join(", ")}%)`}
                  </>
                )}
                {bot.shadow.controllerAction && (
                  <> · Controller {bot.shadow.controllerAction}</>
                )}
              </p>
              {bot.shadow.inferenceMedianMs !== undefined && (
                <p className="manual-steps">
                  Inference {bot.shadow.inferenceMedianMs.toFixed(1)} /{" "}
                  {bot.shadow.inferenceP95Ms?.toFixed(1)} ms median/p95 ·
                  Capture to suggestion {bot.shadow.latencyMedianMs?.toFixed(1)}{" "}
                  / {bot.shadow.latencyP95Ms?.toFixed(1)} ms ·{" "}
                  {bot.shadow.decisionHz?.toFixed(1)} Hz
                </p>
              )}
              {bot.shadow.workerRssMb !== undefined && (
                <p className="manual-steps">
                  Frame age at report {Math.round(bot.shadow.frameAgeMs ?? 0)}{" "}
                  ms · Worker peak {Math.round(bot.shadow.workerRssMb)} MB ·
                  Memory pressure{" "}
                  {bot.shadow.memoryPressure === 1
                    ? "normal"
                    : bot.shadow.memoryPressure === 2
                      ? "warning"
                      : bot.shadow.memoryPressure === 4
                        ? "critical"
                        : "unavailable"}
                </p>
              )}
              {bot.shadow.loaded && (
                <p className="manual-steps">
                  Rules and API remain in control. Space predictions are
                  ignored.
                </p>
              )}
            </div>
          )}
          {s?.phase === "in_game" && <BotFrame />}
        </div>
      )}
      {h?.mode === "live" && <BotProgress />}
      {s && (
        <div className="host-session">
          <h3>
            {s.setup.player} vs. {s.setup.opponent}
          </h3>
          <p className="host-phase">
            {["completed", "canceled", "failed"].includes(s.phase)
              ? "Last session · "
              : ""}
            {s.phase.replaceAll("_", " ")}
          </p>
          <p>{s.error ?? s.message}</p>
          <dl className="lobby-details">
            <div>
              <dt>Lobby</dt>
              <dd>{s.lobby.name}</dd>
            </div>
            <div>
              <dt>Lane</dt>
              <dd>{s.setup.lane}</dd>
            </div>
            <div>
              <dt>Expected player</dt>
              <dd>{s.playerRiotId}</dd>
            </div>
          </dl>
          {s.phase === "awaiting_ready" && (
            <p className="manual-steps">
              Waiting for the player to confirm readiness.
            </p>
          )}
          {s.phase === "champion_select" && h?.mode === "live" && (
            <p className="notice">
              {h.league.pregame?.phase === "locked"
                ? "Vex locked"
                : "Preparing Vex"}
              {h.league.pregame?.keystone
                ? ` · ${h.league.pregame.keystone}`
                : ""}
              {h.league.pregame?.error ? ` · ${h.league.pregame.error}` : ""}
            </p>
          )}
          {(h?.league.lobby?.participants ?? s.participants).map((p) => (
            <p key={p.id} className="participant">
              {p.riotId === h?.league.hostRiotId ? "Bot" : p.riotId}
              <span>
                {p.team === 100
                  ? "Blue"
                  : p.team === 200
                    ? "Red"
                    : "Unverified team"}
              </span>
            </p>
          ))}
          {!["completed", "canceled", "failed"].includes(s.phase) && (
            <button
              className="text-button"
              onClick={() => void controller.cancel()}
            >
              Leave session
            </button>
          )}
        </div>
      )}
    </section>
  );
}
function BotFrame() {
  const [frame, setFrame] = useState<string>();
  useEffect(() => {
    let disposed = false,
      current: string | undefined,
      fetching = false;
    const refresh = async () => {
      if (fetching) return;
      fetching = true;
      try {
        const response = await fetch("/api/bot/frame", {
          headers: { "X-101-Client": "protocol-v1" },
        });
        if (!response.ok) {
          setFrame(undefined);
          return;
        }
        const blob = await response.blob();
        if (disposed) return;
        const next = URL.createObjectURL(blob);
        if (current) URL.revokeObjectURL(current);
        current = next;
        setFrame(next);
      } catch {
        /* Status contains actionable capture errors. */
      } finally {
        fetching = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => {
      disposed = true;
      clearInterval(timer);
      if (current) URL.revokeObjectURL(current);
    };
  }, []);
  return frame ? (
    <img className="bot-frame" src={frame} alt="Mac Vex game view" />
  ) : null;
}
