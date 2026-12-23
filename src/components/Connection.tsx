import { useState } from "react";
import { Check, Wifi, X, Server } from "lucide-react";
import type { PracticeController, PracticeState } from "../domain/practice";
import { Dialog } from "./Dialog";
export function ConnectionStrip({ state }: { state: PracticeState }) {
  const c = state.connection,
    h = c.host;
  const items = [
    ["Host", c.reachable],
    ["Simulator", c.reachable && h?.simulator.connected],
    ["Opponent", c.reachable && h?.simulator.opponentAvailable],
    [
      "Host ready",
      c.reachable &&
        (h?.ready ||
          (h?.session?.hostReady &&
            h.available &&
            !h.recoveryRequired &&
            h.simulator.connected)),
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
              : name === "Opponent"
                ? "Available"
                : name === "Host ready"
                  ? "Confirmed"
                  : "Connected"
            : name === "Opponent"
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
        {c.host?.simulator.error && (
          <p className="connection-error">{c.host.simulator.error}</p>
        )}
        {c.role === "Player" && c.paired && !changeHost && (
          <>
            <p className="manual-steps">
              This app reconnects to its paired host automatically.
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
        {c.role === "Player" && (!c.paired || changeHost) && (
          <>
            <label htmlFor="pairing-code">Pairing code</label>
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
  return (
    <section className="host-room config-body">
      <div className="section-heading">
        <h2>
          <Server size={18} />
          Bot Host
        </h2>
        <span className="tag lime">SIMULATED</span>
      </div>
      {h?.simulator.error && (
        <p className="connection-error">{h.simulator.error}</p>
      )}
      <p className="manual-steps">
        {h?.playerConnected ? "Player app connected" : "Waiting for Player app"}
      </p>
      <div className="host-actions">
        <button
          className="secondary"
          disabled={
            state.pending ||
            !h?.simulator.connected ||
            !h?.simulator.opponentAvailable
          }
          onClick={() => void controller.setAvailable(!h?.available)}
        >
          {h?.available ? "Pause host" : "Resume host"}
        </button>
        {h && (
          <button
            className="secondary"
            onClick={() =>
              void controller.demoConnection(!h.simulator.connected)
            }
          >
            {h.simulator.connected
              ? "Disconnect simulator"
              : "Reconnect simulator"}
          </button>
        )}
        {h?.recoveryRequired && (
          <button
            className="secondary"
            onClick={() => void controller.recovery()}
          >
            Confirm idle & recover
          </button>
        )}
      </div>
      <dl className="lobby-details">
        <div>
          <dt>Simulator state</dt>
          <dd>{h?.simulator.phase ?? "Disconnected"}</dd>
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
          <dt>Opponent</dt>
          <dd>Simulated</dd>
        </div>
      </dl>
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
              <dd>{s.playerName}</dd>
            </div>
          </dl>
          {s.phase === "awaiting_ready" && (
            <p className="manual-steps">
              Waiting for the player to confirm readiness.
            </p>
          )}
          {(h?.simulator.lobby?.participants ?? s.participants).map((p) => (
            <p key={p.id} className="participant">
              {p.name === h?.simulator.hostName ? "Bot" : p.name}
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
