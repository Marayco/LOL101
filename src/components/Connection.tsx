import { useState } from "react";
import { Check, Wifi, X, Server } from "lucide-react";
import type { PracticeController, PracticeState } from "../domain/practice";
import { Dialog } from "./Dialog";
export function ConnectionStrip({ state }: { state: PracticeState }) {
  const c = state.connection,
    h = c.host;
  const items = [
    ["Host", c.reachable],
    ["League", c.reachable && h?.league.connected],
    ["Vex", c.reachable && h?.league.vexAvailable],
    ["Host ready", c.reachable && h?.ready],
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
            {c.error ?? state.notice}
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
  const [copy, setCopy] = useState("");
  const copyPairing = async () => {
    try {
      if (window.botHost101) await window.botHost101.copyPairing();
      else {
        const response = await fetch("/api/pairing-code", {
          headers: { "X-101-Client": "protocol-v1" },
        });
        if (!response.ok) throw new Error("Pairing unavailable.");
        const value = await response.json();
        await navigator.clipboard.writeText(value.code);
      }
      setCopy("Copied. Paste once in Windows → Connection.");
    } catch {
      setCopy("Could not copy. Use npm run host:pair on this Mac.");
    }
  };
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
        <button className="secondary" onClick={() => void copyPairing()}>
          Copy Windows pairing code
        </button>
        <button
          className="secondary"
          disabled={
            state.pending || !h?.league.connected || !h?.league.vexAvailable
          }
          onClick={() => void controller.setAvailable(!h?.available)}
        >
          {h?.available ? "Pause requests" : "Accept requests"}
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
      {copy && (
        <p className="manual-steps" role="status">
          {copy}
        </p>
      )}
      {h?.mode === "live" && (
        <p className="manual-steps">
          Lobby creation, champion picks and start are manual. Client status is
          observed; Vex combat AI is not implemented.
        </p>
      )}
      {s && (
        <div className="host-session">
          <h3>
            {s.setup.player} vs. {s.setup.opponent}
          </h3>
          <p className="host-phase">{s.phase.replaceAll("_", " ")}</p>
          <p>{s.error ?? s.message}</p>
          <dl className="lobby-details">
            <div>
              <dt>Lobby</dt>
              <dd>{s.lobby.name}</dd>
            </div>
            <div>
              <dt>Password</dt>
              <dd>{s.lobby.password}</dd>
            </div>
            <div>
              <dt>Expected player</dt>
              <dd>{s.playerRiotId}</dd>
            </div>
          </dl>
          {s.phase === "preparing_lobby" && h?.mode === "live" && (
            <>
              <p>
                In League: create a password-protected custom game on Summoner’s
                Rift with the name and password above.
              </p>
              <button
                className="primary"
                onClick={() => void controller.privateLobby()}
              >
                Private lobby prepared
              </button>
            </>
          )}
          {s.phase === "awaiting_ready" && (
            <button
              className="primary"
              disabled={s.hostReady || state.pending}
              onClick={() => void controller.hostReady()}
            >
              {s.hostReady ? "Host ready" : "Confirm host ready"}
            </button>
          )}
          {s.phase === "starting" && h?.mode === "live" && (
            <p className="notice">
              Both ready. Start champion select manually in the Mac League
              client. Select Vex there; the Windows player selects{" "}
              {s.setup.player}.
            </p>
          )}
          {s.participants.map((p) => (
            <p key={p.id} className="participant">
              {p.riotId}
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
              Cancel coordination
            </button>
          )}
        </div>
      )}
    </section>
  );
}
