import { useEffect, useState, useSyncExternalStore } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  ArrowLeft,
  Check,
  ChevronDown,
  Crosshair,
  Swords,
  Shield,
  Clock3,
  RotateCcw,
  X,
  CircleHelp,
  Sparkles,
  Radio,
  Flag,
  CircleCheck,
  Monitor,
  Search,
  SlidersHorizontal,
  Square,
} from "lucide-react";
import {
  champion,
  champions,
  lanes,
  ranks,
  type Rank,
  type Lane,
  readSetup,
  type PracticeSetup,
} from "./domain/catalog";
import { PracticeController, type Phase } from "./domain/practice";
import { Dialog } from "./components/Dialog";
import {
  ConnectionDialog,
  ConnectionStrip,
  HostRoom,
} from "./components/Connection";
import { ChampionArt } from "./components/ChampionArt";
import { terminal } from "../shared/protocol";
import type { PracticeState } from "./domain/practice";
const controller = new PracticeController(readSetup());
if (import.meta.hot) import.meta.hot.dispose(() => controller.dispose());
const time = (seconds: number) =>
  `${Math.floor(seconds / 60)
    .toString()
    .padStart(2, "0")}:${Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0")}`;
const rankColors: Record<Rank, string> = {
  Iron: "#9d9c97",
  Bronze: "#cba385",
  Silver: "#bfcdd6",
  Gold: "#e9ce83",
  Platinum: "#94cdcb",
  Emerald: "#8edbb2",
  Diamond: "#9bbce9",
  Master: "#caa1e7",
  Grandmaster: "#eaa195",
  Challenger: "#eed396",
};
function RankIcon({ rank, size = 23 }: { rank: Rank; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      style={{ color: rankColors[rank] }}
    >
      <path
        d="m14 3 8 7-2 10-6 5-6-5-2-10z"
        stroke="currentColor"
        strokeWidth="1.5"
        fill="currentColor"
        fillOpacity=".1"
      />
      <path d="m14 8 4 5-4 7-4-7z" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="m2 9 4 3M26 9l-4 3M3 17l5 1M25 17l-5 1"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  );
}
function LaneIcon({ lane, size = 20 }: { lane: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M3 3h18v18H3z"
        stroke="currentColor"
        strokeWidth="1"
        opacity=".3"
      />
      {lane === "Top" ? (
        <path d="M4 19V5h14" stroke="currentColor" strokeWidth="3" />
      ) : lane === "Mid" ? (
        <path d="m5 19 14-14" stroke="currentColor" strokeWidth="3" />
      ) : lane === "Bottom" ? (
        <path d="M6 19h14V5" stroke="currentColor" strokeWidth="3" />
      ) : (
        <>
          <path
            d="m7 6 5 4 5-4v7l-5 6-5-6z"
            stroke="currentColor"
            strokeWidth="2"
          />
          <path d="M12 10v9" stroke="currentColor" strokeWidth="2" />
        </>
      )}
    </svg>
  );
}
function Matchup({
  setup,
  onChoose,
  compact = false,
}: {
  setup: PracticeSetup;
  onChoose?: (side: "player" | "opponent") => void;
  compact?: boolean;
}) {
  return (
    <div className={`matchup ${compact ? "compact" : ""}`}>
      {(["player", "opponent"] as const).map((side) => (
        <div className={`champion-card ${side}`} key={side}>
          <ChampionArt id={setup[side]} size="card" />
          <div className="card-shade" />
          <div className="champion-top">
            <span className={`tag ${side === "player" ? "lime" : ""}`}>
              {side === "player" ? "YOUR CHAMPION" : "SIMULATED OPPONENT"}
            </span>
            {side === "player" ? <Crosshair size={18} /> : <Swords size={18} />}
          </div>
          <div className="champion-bottom">
            <p>{champion(setup[side]).title}</p>
            <h2>{champion(setup[side]).name}</h2>
            {onChoose && (
              <button
                className="change-champion"
                aria-label={`Change ${side === "player" ? "your" : "opponent"} champion`}
                onClick={() => onChoose(side)}
              >
                Change champion <ChevronDown size={15} />
              </button>
            )}
          </div>
        </div>
      ))}
      <div className="versus">VS</div>
    </div>
  );
}
function Stepper({ phase }: { phase: Phase }) {
  const current = {
    setup: 0,
    queue: 1,
    ready: 1,
    lobby: 1,
    champion_select: 2,
    loading: 1,
    session: 2,
    review: 3,
  }[phase];
  return (
    <div className="stepper" aria-label="Practice progress">
      {["Set up", "Find opponent", "Practice", "Review"].map((label, i) => (
        <div
          className={`step ${current === i ? "active" : ""} ${i < current ? "done" : ""}`}
          key={label}
        >
          <span>{i < current ? <Check size={12} /> : `0${i + 1}`}</span>
          <b>{label}</b>
          {i < 3 && <div className="step-line" />}
        </div>
      ))}
    </div>
  );
}
function DemoReview({ state }: { state: PracticeState }) {
  const setup = state.setup;
  return (
    <div className="review">
      <div className="sample-banner">
        <Sparkles size={20} />
        <div>
          <b>Sample review · Demo data</b>
          <p>
            Illustrative numbers and coaching, not observations from your
            session. Example timestamps belong to a fictional 10-minute lane.
          </p>
        </div>
        <span className="tag">DEMO COMPLETED</span>
      </div>
      <div className="review-context">
        <div className="review-portraits">
          <ChampionArt id={setup.player} />
          <ChampionArt id={setup.opponent} />
        </div>
        <div>
          <h2>
            {setup.player} <span>vs.</span> {setup.opponent}
          </h2>
          <p>
            {setup.lane} lane · {setup.rank} demo preset
          </p>
        </div>
        <div className="actual-duration">
          <Clock3 size={16} />
          <span>
            Demo walkthrough time <b>{time(state.result!.elapsed)}</b>
          </span>
        </div>
      </div>
      <div className="metrics">
        <div>
          <span>SAMPLE CS AT 10:00</span>
          <strong>
            {state.result!.cs}
            <small> / {state.result!.csTarget} target</small>
          </strong>
          <p>A few more last hits to find.</p>
        </div>
        <div>
          <span>SAMPLE POSITIVE TRADES</span>
          <strong>
            4<small> / 6 trades</small>
          </strong>
          <p>Short trades create better windows.</p>
        </div>
        <div>
          <span>SAMPLE RECALL TIMING</span>
          <strong>
            1<small> clean reset</small>
          </strong>
          <p>A full crash buys breathing room.</p>
        </div>
      </div>
      <div className="section-heading review-section-title">
        <h2>Moments that matter</h2>
        <span className="muted-small">2 fictional coaching examples</span>
      </div>
      <div className="coaching-moments">
        {state.result!.moments.map((m) => (
          <article key={m.time} className={`moment ${m.kind}`}>
            <div className="moment-head">
              <span className="moment-time">{m.time}</span>
              <span className="moment-kind">
                {m.kind === "keep" ? (
                  <CircleCheck size={15} />
                ) : (
                  <Crosshair size={15} />
                )}{" "}
                {m.kind === "keep" ? "KEEP DOING THIS" : "TRY THIS NEXT TIME"}
              </span>
            </div>
            <h3>{m.title}</h3>
            <p>{m.observation}</p>
            <div className="coaching-details">
              <div>
                <b>Why it matters</b>
                <p>{m.consequence}</p>
              </div>
              <div>
                <b>A better next move</b>
                <p>{m.alternative}</p>
              </div>
            </div>
            <div className="moment-drill">
              <Flag size={16} />
              <span>{m.drill}</span>
            </div>
          </article>
        ))}
      </div>
      <div className="repeat-panel">
        <div>
          <div className="eyebrow">YOUR NEXT REP</div>
          <h3>Same lane. Same matchup.</h3>
          <p>
            Run it back with {setup.player} against {setup.opponent}, with the
            same setup.
          </p>
        </div>
        <div>
          <button className="primary" onClick={controller.repeat}>
            <RotateCcw size={17} />
            Repeat this setup
            <ArrowRight size={18} />
          </button>
          <button className="text-button" onClick={() => controller.back()}>
            <SlidersHorizontal size={15} />
            Adjust practice setup
          </button>
        </div>
      </div>
      <p className="analysis-note">
        Analysis limit: no game data, recording or replay was collected. These
        examples demonstrate review structure and do not measure your skill.
      </p>
    </div>
  );
}
export default function App() {
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
  );
  const { phase, setup, connection, session } = state;
  const operator = connection.role === "Bot Host";
  const [picker, setPicker] = useState<"player" | "opponent" | null>(null);
  const [query, setQuery] = useState("");
  const [connect, setConnect] = useState(false);
  const [help, setHelp] = useState(false);
  const [stop, setStop] = useState(false);
  useEffect(() => {
    controller.start();
    return () => controller.dispose();
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem("101-setup", JSON.stringify(setup));
    } catch {}
  }, [setup]);
  useEffect(() => {
    document.getElementById("phase-heading")?.focus();
  }, [phase]);
  const titles: Record<Phase, string> = {
    setup: "Practice",
    queue: "Preparing your lobby.",
    lobby: "Join the lobby.",
    ready: "Ready to start.",
    champion_select: "Champion select.",
    loading: "Loading.",
    session: "Session in progress.",
    review: "Session complete.",
  };
  const busy = state.pending || !connection.reachable;
  const pickerChampions = champions.filter((c) =>
    c.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const canRequest = connection.host?.ready;
  const back = () => {
    if (operator) return;
    if (session && !terminal(session.phase)) setStop(true);
    else void controller.back();
  };
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a
          className="wordmark"
          href="#"
          aria-label="101 practice home"
          onClick={(e) => {
            e.preventDefault();
            back();
          }}
        >
          1<span>0</span>1<span className="logo-dot">.</span>
        </a>
        <div className="brand-caption">THE LANING LAB</div>
        <div className="nav-label">{connection.role.toUpperCase()}</div>
        <button className="nav-item selected" onClick={back}>
          <Crosshair size={19} />
          {operator ? "Bot Host" : "Practice room"}
        </button>
        <button className="nav-item" onClick={() => setConnect(true)}>
          <Monitor size={19} />
          Connection
        </button>
        <button className="nav-item" onClick={() => setHelp(true)}>
          <CircleHelp size={19} />
          How it works
        </button>
        <div className="sidebar-bottom">
          <div className="connection">
            <span
              className={`status-dot ${connection.reachable ? "" : "offline"}`}
            />
            {connection.reachable ? "Host connected" : "Host disconnected"}
          </div>
          <div className="version">
            101 / {connection.role.toUpperCase()}
            <Monitor size={14} />
          </div>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <div>
            <span className="topbar-label">{connection.role}</span>
            <span className="topbar-divider" />
            <span className="topbar-sub">Simulated practice</span>
          </div>
          <button className="demo-pill" onClick={() => setConnect(true)}>
            <span
              className={`status-dot ${connection.reachable ? "" : "offline"}`}
            />
            {connection.host ? "DEMO HOST" : "PAIR HOST"}
          </button>
        </header>
        <main>
          <div className="page-heading">
            <h1 id="phase-heading" tabIndex={-1}>
              {operator ? "Bot Host." : titles[phase]}
            </h1>
            <div className="session-format">
              <Clock3 size={17} />
              <span>1v1 laning</span>
            </div>
          </div>
          <ConnectionStrip state={state} />
          {!operator && <Stepper phase={phase} />}
          {(state.notice || connection.error) && (
            <div className="notice" role="status">
              <CircleHelp size={17} />
              {state.notice ?? connection.error}
              <button className="text-button" onClick={() => setConnect(true)}>
                Connection
              </button>
            </div>
          )}
          {operator ? (
            <HostRoom state={state} controller={controller} />
          ) : (
            <>
              {phase === "setup" && (
                <div className="setup-layout">
                  <section className="matchup-section">
                    <div className="section-heading">
                      <h2>Your matchup</h2>
                    </div>
                    <div className="lane-field">
                      <div>
                        <LaneIcon lane={setup.lane} size={23} />
                        <label htmlFor="practice-lane">Your lane</label>
                      </div>
                      <div className="lane-dropdown">
                        <select
                          id="practice-lane"
                          value={setup.lane}
                          onChange={(e) =>
                            controller.updateSetup({
                              lane: e.target.value as Lane,
                            })
                          }
                        >
                          {lanes.map((lane) => (
                            <option key={lane}>{lane}</option>
                          ))}
                        </select>
                        <ChevronDown size={16} />
                      </div>
                    </div>
                    <Matchup
                      setup={setup}
                      onChoose={(side) => {
                        setQuery("");
                        setPicker(side);
                      }}
                    />
                    <div className="matchup-caption">
                      <span>
                        <LaneIcon lane={setup.lane} size={16} />
                        {setup.lane} lane
                      </span>
                    </div>
                  </section>
                  <section className="config-section">
                    <div className="section-heading">
                      <h2>Opponent rank</h2>
                    </div>
                    <div className="config-body rank-config">
                      <div className="selected-rank">
                        <RankIcon rank={setup.rank} size={40} />
                        <div>
                          <h3>{setup.rank}</h3>
                        </div>
                        <span className="tag lime">DEMO PRESET</span>
                      </div>
                      <div
                        className="rank-grid"
                        role="group"
                        aria-label="Opponent rank"
                      >
                        {ranks.map((rank) => (
                          <button
                            key={rank}
                            disabled={rank !== "Iron"}
                            aria-pressed={setup.rank === rank}
                            className={setup.rank === rank ? "active" : ""}
                            onClick={() => controller.updateSetup({ rank })}
                          >
                            <RankIcon rank={rank} />
                            <span>{rank}</span>
                            {setup.rank === rank && <Check size={14} />}
                          </button>
                        ))}
                      </div>
                      <p className="rank-note">
                        Only the Iron preset exists. Ranks do not change the
                        simulation.
                      </p>
                      <div className="session-summary">
                        <Clock3 size={16} />
                        <span>10-minute demo</span>
                      </div>
                      <button
                        className="primary full"
                        disabled={state.pending || !canRequest}
                        onClick={() => void controller.startQueue()}
                      >
                        Request session
                        <ArrowRight size={19} />
                      </button>
                      {!connection.paired && (
                        <button
                          className="text-button full"
                          onClick={() => setConnect(true)}
                        >
                          Pair with a Bot Host
                        </button>
                      )}
                    </div>
                  </section>
                </div>
              )}
              {[
                "queue",
                "lobby",
                "ready",
                "champion_select",
                "loading",
              ].includes(phase) && (
                <section className="transition-room">
                  <div className="transition-visual">
                    <Matchup setup={setup} compact />
                    <div className="match-label">
                      <LaneIcon lane={setup.lane} />
                      {setup.lane}
                      <span />
                      {setup.rank} · Demo
                    </div>
                  </div>
                  <div className="transition-content" aria-live="polite">
                    {phase === "queue" && (
                      <>
                        <div className="orbit">
                          <div />
                          <Swords size={28} />
                        </div>
                        <h2>
                          {session?.phase === "requested"
                            ? "Session requested"
                            : "Preparing lobby"}
                        </h2>
                        <p>{session?.message}</p>
                        {state.notice && (
                          <button
                            className="primary"
                            disabled={busy}
                            onClick={() => void controller.startQueue()}
                          >
                            Retry request
                          </button>
                        )}
                      </>
                    )}
                    {phase === "lobby" && (
                      <>
                        <h2>
                          {session?.phase === "verifying_lobby"
                            ? "Verifying participants"
                            : "Join the simulated lobby"}
                        </h2>
                        {session?.phase === "waiting_for_player" && (
                          <button
                            className="primary full"
                            disabled={busy}
                            onClick={() => void controller.join()}
                          >
                            Join demo lobby
                            <ArrowRight size={18} />
                          </button>
                        )}
                        {session?.phase === "verifying_lobby" && (
                          <p>{session.message}</p>
                        )}
                      </>
                    )}
                    {phase === "ready" && (
                      <>
                        <div className="ready-icon">
                          <Swords size={30} />
                        </div>
                        <h2>
                          {setup.player} <em>vs.</em> {setup.opponent}
                        </h2>
                        <div className="participant-checks">
                          <p>
                            <Check size={15} />
                            Expected players verified
                          </p>
                          <p>
                            <Check size={15} />
                            Opposite teams verified
                          </p>
                          <p>
                            {session?.hostReady ? (
                              <Check size={15} />
                            ) : (
                              <Clock3 size={15} />
                            )}
                            Host{" "}
                            {session?.hostReady
                              ? "ready"
                              : "confirmation pending"}
                          </p>
                        </div>
                        {session?.phase === "awaiting_ready" ? (
                          <>
                            <div className="ready-count">
                              <span>{state.readyRemaining}s</span> to confirm
                            </div>
                            <button
                              className="primary full"
                              disabled={busy || session.playerReady}
                              onClick={() => void controller.accept()}
                            >
                              {session.playerReady
                                ? "Player ready"
                                : "Ready to start"}
                              <Check size={18} />
                            </button>
                          </>
                        ) : (
                          <p>{session?.message}</p>
                        )}
                      </>
                    )}
                    {phase === "champion_select" && (
                      <>
                        <h2>Preparing champions</h2>
                        <p>Simulating champion select.</p>
                      </>
                    )}
                    {phase === "loading" && (
                      <>
                        <div className="orbit">
                          <div />
                          <Crosshair size={28} />
                        </div>
                        <h2>Loading the match</h2>
                        <p>Demo session</p>
                      </>
                    )}
                    <button
                      className="text-button"
                      disabled={busy}
                      onClick={() => void controller.back()}
                    >
                      <X size={15} />
                      Cancel session
                    </button>
                  </div>
                </section>
              )}
              {phase === "session" && (
                <div className="session-layout">
                  <section>
                    <Matchup setup={setup} compact />
                    <div className="matchup-caption">
                      <span>
                        <LaneIcon lane={setup.lane} />
                        {setup.lane} lane
                      </span>
                      <span>Simulated match</span>
                    </div>
                  </section>
                  <section className="session-controls">
                    <div className="section-heading">
                      <h2>
                        <span className="status-dot" />
                        Demo session
                      </h2>
                      <span className="tag lime">IN PROGRESS</span>
                    </div>
                    <div className="session-controls-body">
                      <div className="timer-caption">SESSION TIME</div>
                      <div
                        className="big-timer"
                        aria-label={`Session time ${time(state.elapsed)}`}
                      >
                        {time(state.elapsed)}
                        <span>/ 10:00</span>
                      </div>
                      <div className="session-info">
                        <h3>
                          {setup.player} vs. {setup.opponent}
                        </h3>
                        <p>Simulated gameplay. The review uses sample data.</p>
                      </div>
                      <button
                        className="primary full"
                        disabled={busy}
                        onClick={() => void controller.finish()}
                      >
                        Finish demo & review
                        <ArrowRight size={18} />
                      </button>
                      <button
                        className="secondary full"
                        onClick={() => setStop(true)}
                      >
                        <Square size={14} />
                        Leave session
                      </button>
                    </div>
                  </section>
                </div>
              )}
              {phase === "review" && state.result && (
                <DemoReview state={state} />
              )}
            </>
          )}
          <footer>
            <span>101</span>
            <span>
              Not endorsed by Riot Games. All opponents and matches are
              simulated.
            </span>
          </footer>
        </main>
      </div>
      {connect && (
        <ConnectionDialog
          state={state}
          controller={controller}
          onClose={() => setConnect(false)}
        />
      )}
      {picker && (
        <Dialog
          title={
            picker === "player"
              ? "Choose your champion"
              : "Choose your opponent"
          }
          onClose={() => setPicker(null)}
        >
          <div className="champion-search">
            <Search size={18} />
            <input
              aria-label="Search champions"
              placeholder="Search champions…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoFocus
            />
          </div>
          <div className="champion-grid">
            {pickerChampions.map((c) => (
              <button
                key={c.id}
                className={setup[picker] === c.id ? "selected" : ""}
                aria-label={`Select ${c.name}`}
                onClick={() => {
                  controller.updateSetup({ [picker]: c.id });
                  setPicker(null);
                }}
              >
                <ChampionArt id={c.id} />
                <b>{c.name}</b>
                <small>{c.tags.join(" · ")}</small>
                {setup[picker] === c.id && <Check size={15} />}
              </button>
            ))}
          </div>
          {!pickerChampions.length && (
            <p className="empty-result">
              No champions found. Try another name.
            </p>
          )}
        </Dialog>
      )}
      {help && (
        <Dialog title="How it works" onClose={() => setHelp(false)}>
          <div className="help-content">
            <div className="help-step">
              <div>
                <h3>Player</h3>
                <p>
                  Choose a lane and a matchup, request a session, join the
                  simulated lobby and confirm you are ready.
                </p>
              </div>
            </div>
            <div className="help-step">
              <div>
                <h3>Bot Host</h3>
                <p>
                  Owns the session. It checks both players, handles the ready
                  check, runs the simulated match and recovers when a connection
                  drops.
                </p>
              </div>
            </div>
            <div className="help-note">
              <Shield size={20} />
              <p>
                Everything here is simulated. 101 does not connect to the League
                of Legends client or servers. Champion images load from Riot's
                public Data Dragon.
              </p>
            </div>
          </div>
        </Dialog>
      )}
      {stop && (
        <Dialog title="Cancel this session?" onClose={() => setStop(false)}>
          <p className="dialog-copy">
            End this demo session and return to setup.
          </p>
          <div className="stop-actions">
            <button
              className="primary"
              disabled={busy}
              onClick={() => void controller.back().then(() => setStop(false))}
            >
              Cancel & return to setup
            </button>
            <button className="text-button" onClick={() => setStop(false)}>
              Continue session
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
