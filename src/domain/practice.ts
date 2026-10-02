import { defaultSetup, type PracticeSetup } from "./catalog";
import { simulatedSession, type DemoResult } from "./simulation";
import { playerTransport, type PlayerTransport } from "../host/transport";
import {
  ProtocolError,
  terminal,
  type ConnectionStatus,
  type Session,
  type SessionRequest,
  type Command,
} from "../../shared/protocol";
export type Phase =
  | "setup"
  | "queue"
  | "lobby"
  | "ready"
  | "champion_select"
  | "loading"
  | "session"
  | "review";
export interface PracticeState {
  phase: Phase;
  setup: PracticeSetup;
  elapsed: number;
  readyRemaining: number;
  notice?: string;
  result?: DemoResult;
  connection: ConnectionStatus;
  session?: Session;
  pending: boolean;
  playerRiotId: string;
}
/** Player-side presentation commands. The remote Bot Host owns the session state. */
export class PracticeController {
  private state: PracticeState;
  private listeners = new Set<() => void>();
  private interval?: ReturnType<typeof setInterval>;
  private polling = false;
  private request?: SessionRequest;
  private dismissed?: string;
  private commands = new Map<string, Command>();
  private setupEdited = false;
  constructor(
    setup = defaultSetup,
    private transport: PlayerTransport = playerTransport,
  ) {
    this.state = {
      phase: "setup",
      setup: { ...setup, rank: "Iron" },
      elapsed: 0,
      readyRemaining: 15,
      pending: false,
      connection: { role: "Player", paired: false, reachable: false },
      playerRiotId: "Player#101",
    };
    try {
      this.state.playerRiotId =
        localStorage.getItem("101-player-riot-id") ?? "Player#101";
      this.dismissed = sessionStorage.getItem("101-dismissed") ?? undefined;
    } catch {}
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private set(update: Partial<PracticeState>) {
    this.state = { ...this.state, ...update };
    this.listeners.forEach((fn) => fn());
  }
  start = () => {
    if (this.interval) return;
    void this.refresh();
    this.interval = setInterval(() => void this.refresh(), 1000);
  };
  dispose = () => {
    clearInterval(this.interval);
    this.interval = undefined;
    this.listeners.clear();
  };
  updateSetup(update: Partial<PracticeSetup>) {
    if (update.rank && update.rank !== "Iron") return;
    if (this.state.phase === "setup") {
      this.request = undefined;
      this.setupEdited = true;
      this.set({
        setup: { ...this.state.setup, ...update },
        notice: undefined,
      });
    }
  }
  updatePlayerId = (value: string) => {
    if (this.state.phase === "setup") {
      this.request = undefined;
      this.setupEdited = true;
      this.set({ playerRiotId: value });
      try {
        localStorage.setItem("101-player-riot-id", value);
      } catch {}
    }
  };
  async refresh() {
    if (this.polling) return;
    this.polling = true;
    try {
      const connection = await this.transport.connection();
      if (!connection.reachable) {
        this.set({ connection });
        return;
      }
      if (
        connection.host?.mode === "live" &&
        this.state.phase === "setup" &&
        this.state.setup.lane !== "Mid"
      )
        this.updateSetup({ lane: "Mid" });
      if (
        connection.host?.mode === "live" &&
        this.state.phase === "setup" &&
        connection.playerAccount
      ) {
        this.set({ playerRiotId: connection.playerAccount.riotId ?? "" });
      } else if (
        connection.host?.mode === "live" &&
        this.state.playerRiotId === "Player#101"
      ) {
        this.set({ playerRiotId: "" });
      }
      const session = connection.host?.session;
      if (!session || session.id === this.dismissed) {
        this.set({
          connection,
          ...(session && this.state.session?.id === session.id
            ? { session }
            : {}),
        });
        return;
      }
      const phases: Record<Session["phase"], Phase> = {
        requested: "queue",
        preparing_lobby: "queue",
        waiting_for_player: "lobby",
        verifying_lobby: "lobby",
        awaiting_ready: "ready",
        starting: "ready",
        champion_select: "champion_select",
        loading: "loading",
        in_game: "session",
        completed: "review",
        canceled: "setup",
        failed: "setup",
      };
      const phase = phases[session.phase];
      if (["failed", "canceled"].includes(session.phase)) {
        this.dismissed = session.id;
        this.request = undefined;
      }
      const result =
        phase === "review" && connection.host?.mode === "demo"
          ? simulatedSession.summarize(session.setup, session.elapsed, true)
          : undefined;
      this.set({
        connection,
        session,
        phase,
        setup: ["failed", "canceled"].includes(session.phase)
          ? this.state.setup
          : session.setup,
        elapsed: session.elapsed,
        readyRemaining: session.readyRemaining ?? 0,
        result,
        ...(["failed", "canceled"].includes(session.phase) &&
        connection.role === "Player" &&
        !this.setupEdited
          ? {
              notice:
                session.phase === "failed"
                  ? `Last session failed: ${session.error ?? session.message}`
                  : session.message,
            }
          : {}),
      });
    } catch {
      this.set({
        connection: {
          ...this.state.connection,
          reachable: false,
          error: "Player gateway unavailable. Start the local Player service.",
        },
      });
    } finally {
      this.polling = false;
    }
  }
  private async execute(path: string, body: unknown) {
    if (this.state.pending) return;
    this.set({ pending: true, notice: undefined });
    try {
      await this.transport.post(path, body);
      await this.refresh();
      return true;
    } catch (error) {
      this.set({
        notice: error instanceof Error ? error.message : "Request failed.",
      });
      if (error instanceof ProtocolError) return error;
      return false;
    } finally {
      this.set({ pending: false });
    }
  }
  startQueue = async () => {
    if (this.state.pending || !["setup", "queue"].includes(this.state.phase))
      return;
    if (!this.state.connection.reachable) {
      this.set({ notice: "Connect to a Bot Host first." });
      return;
    }
    this.setupEdited = false;
    this.request ??= {
      requestId: crypto.randomUUID(),
      setup: { ...this.state.setup },
      playerRiotId:
        this.state.connection.host?.mode === "demo"
          ? this.state.playerRiotId || "Player#101"
          : this.state.playerRiotId,
    };
    await this.execute("/v1/sessions", this.request);
  };
  private command = async (
    kind: string,
    operator = false,
    lane?: PracticeSetup["lane"],
  ) => {
    const session = this.state.session;
    if (!session) return;
    const key = session.id + ":" + kind;
    const command = this.commands.get(key) ?? {
      commandId: crypto.randomUUID(),
      revision: session.revision,
    };
    this.commands.set(key, command);
    const outcome = await this.execute(
      `/${operator ? "operator" : "v1"}/sessions/${session.id}/${kind}`,
      lane ? { ...command, lane } : command,
    );
    // A retry retains its identity until the outcome is observed. New readiness after a changed lobby gets a new command.
    if (outcome === true || outcome instanceof ProtocolError) {
      this.commands.delete(key);
      if (outcome instanceof ProtocolError) await this.refresh();
    }
  };
  openLeague = () => this.execute("/player/open-league", {});
  confirmLane = () =>
    this.command("lane", false, this.state.session?.setup.lane);
  accept = () => this.command("ready");
  join = () =>
    this.state.connection.host?.mode === "live"
      ? this.execute("/player/join-lobby", {
          sessionId: this.state.session?.id,
        })
      : this.command("demo_join");
  finish = () => this.command("demo_finish");
  hostReady = () => this.command("host_ready", true);
  privateLobby = () => this.command("private_lobby", true);
  setAvailable = (ready: boolean) =>
    this.execute("/operator/availability", { ready });
  recovery = () => this.execute("/operator/recovery", {});
  demoConnection = (connected: boolean) =>
    this.execute("/operator/demo/connection", { connected });
  cancel = () => this.command("cancel");
  back = async () => {
    const session = this.state.session;
    if (session && !terminal(session.phase)) {
      await this.cancel();
      if (
        !this.state.connection.reachable ||
        !this.state.session ||
        !terminal(this.state.session.phase)
      )
        return;
    }
    this.dismissed = session?.id;
    try {
      if (this.dismissed)
        sessionStorage.setItem("101-dismissed", this.dismissed);
    } catch {}
    this.request = undefined;
    this.set({
      phase: "setup",
      session: undefined,
      result: undefined,
      elapsed: 0,
      notice: undefined,
    });
  };
  repeat = async () => {
    if (this.state.phase !== "review") return;
    await this.back();
    await this.startQueue();
  };
  pair = (code: string) => this.execute("/pair", { code });
  unpair = async () => {
    await this.execute("/unpair", {});
    this.set({
      connection: { role: "Player", paired: false, reachable: false },
    });
  };
}
