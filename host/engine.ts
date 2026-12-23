import { randomUUID } from "node:crypto";
import {
  ProtocolError,
  terminal,
  type Session,
  type SessionRequest,
  type Command,
  type HostStatus,
  type SimulatorObservation,
} from "../shared/protocol";
import type { MatchAdapter } from "./adapters/types";
/** A repeatable, letters-only lobby name derived from the request. */
export function lobbyName(requestId: string) {
  const suffix = requestId
    .replaceAll("-", "")
    .slice(0, 8)
    .split("")
    .map((char) => "ABCDEF"[parseInt(char, 16) % 6])
    .join("");
  return `101-Practice-${suffix}`;
}
export interface Journal {
  sessions: Session[];
  available: boolean;
  recoveryRequired: boolean;
}
const READY_MS = 15000;
export class HostEngine {
  private sessions: Session[];
  private available: boolean;
  private recoveryRequired: boolean;
  private playerSeen = 0;
  private observation: SimulatorObservation = {
    connected: false,
    opponentAvailable: false,
    idle: false,
    phase: "Unknown",
  };
  private serial: Promise<unknown> = Promise.resolve();
  constructor(
    readonly adapter: MatchAdapter,
    readonly hostId: string,
    private save: (journal: Journal) => void = () => {},
    journal?: Journal,
    private now = Date.now,
  ) {
    this.sessions = journal?.sessions ?? [];
    this.available = journal?.available ?? true;
    this.recoveryRequired = journal?.recoveryRequired ?? false;
    const session = this.current();
    if (session && !terminal(session.phase)) {
      session.phase = "failed";
      session.error =
        "Host restarted during a session. Confirm recovery in the Bot Host.";
      session.playerReady = false;
      session.hostReady = false;
      session.revision++;
      this.recoveryRequired = true;
      this.persist();
    }
  }
  private current() {
    return this.sessions.at(-1);
  }
  private persist() {
    this.save({
      sessions: this.sessions,
      available: this.available,
      recoveryRequired: this.recoveryRequired,
    });
  }
  private run<T>(action: () => T | Promise<T>): Promise<T> {
    const next = this.serial.then(action, action);
    this.serial = next.catch(() => {});
    return next;
  }
  private change(s: Session, phase: Session["phase"], message: string) {
    s.phase = phase;
    s.message = message;
    s.updatedAt = this.now();
    s.revision++;
    this.persist();
  }
  status(touch = false): HostStatus {
    if (touch) this.playerSeen = this.now();
    const session = this.current();
    return structuredClone({
      protocolVersion: 1,
      hostId: this.hostId,
      role: "Bot Host",
      mode: this.adapter.mode,
      simulator: this.observation,
      available: this.available,
      ready:
        this.available &&
        this.observation.connected &&
        this.observation.opponentAvailable &&
        this.observation.idle &&
        !this.recoveryRequired &&
        (!session || terminal(session.phase)),
      recoveryRequired: this.recoveryRequired,
      session: session
        ? {
            ...session,
            readyRemaining:
              session.phase === "awaiting_ready"
                ? Math.max(
                    0,
                    Math.ceil(
                      (READY_MS - (this.now() - session.updatedAt)) / 1000,
                    ),
                  )
                : undefined,
          }
        : undefined,
      revision: session?.revision ?? 0,
      playerConnected:
        this.playerSeen > 0 && this.now() - this.playerSeen < 8000,
    });
  }
  request(request: SessionRequest) {
    return this.run(async () => {
      const existing = this.sessions.find(
        (s) => s.requestId === request.requestId,
      );
      if (existing) {
        if (
          JSON.stringify(existing.setup) !== JSON.stringify(request.setup) ||
          existing.playerName !== request.playerName
        )
          throw new ProtocolError(
            "ID_CONFLICT",
            "This request ID already belongs to a different setup.",
          );
        return structuredClone(existing);
      }
      if (!this.status().ready)
        throw new ProtocolError(
          "HOST_NOT_READY",
          this.recoveryRequired
            ? "Recovery must be confirmed in the Bot Host."
            : "The host is not ready for another session.",
        );
      if (request.setup.rank !== "Iron")
        throw new ProtocolError(
          "IRON_ONLY",
          "Only the experimental Iron preset is available.",
        );
      if (request.playerName === this.observation.hostName)
        throw new ProtocolError(
          "SAME_NAME",
          "Player and host must use different names.",
        );
      const s: Session = {
        id: randomUUID(),
        requestId: request.requestId,
        setup: request.setup,
        playerName: request.playerName,
        phase: "requested",
        revision: 1,
        createdAt: this.now(),
        updatedAt: this.now(),
        elapsed: 0,
        lobby: { name: lobbyName(request.requestId) },
        participants: [],
        playerReady: false,
        hostReady: false,
        verified: false,
        startIssued: false,
        hostName: this.observation.hostName,
        message: "Session requested.",
        commandIds: [],
      };
      this.sessions.push(s);
      this.playerSeen = this.now();
      this.persist();
      return structuredClone(s);
    });
  }
  command(
    id: string,
    kind:
      "lane" | "ready" | "cancel" | "host_ready" | "demo_join" | "demo_finish",
    command: Command & { lane?: Session["setup"]["lane"] },
    operator = false,
  ) {
    return this.run(async () => {
      const s = this.sessions.find((s) => s.id === id);
      if (!s || s.id !== this.current()?.id)
        throw new ProtocolError("NO_SESSION", "Session not found.", 404);
      if (s.commandIds.includes(command.commandId)) return structuredClone(s);
      if (kind === "host_ready" && !operator)
        throw new ProtocolError(
          "OPERATOR_REQUIRED",
          "Only the local Bot Host can confirm this step.",
          403,
        );
      if (kind !== "cancel" && command.revision !== s.revision)
        throw new ProtocolError(
          "STALE_STATE",
          "Session changed. Review the current status before confirming.",
        );
      if (
        kind === "ready" &&
        s.phase === "awaiting_ready" &&
        this.now() - s.updatedAt >= READY_MS
      ) {
        s.playerReady = false;
        s.hostReady = false;
        this.change(
          s,
          "canceled",
          "Ready check expired. Request another session when ready.",
        );
        throw new ProtocolError("READY_EXPIRED", "Ready check expired.");
      }
      if (terminal(s.phase)) {
        if (kind !== "cancel")
          throw new ProtocolError(
            "TERMINAL_SESSION",
            "This session has ended.",
          );
      } else if (kind === "cancel") {
        s.playerReady = false;
        s.hostReady = false;
        this.change(s, "canceled", "Session canceled.");
        await this.adapter.cancel(s);
      } else if (kind === "demo_join") {
        if (s.phase !== "waiting_for_player")
          throw new ProtocolError("WRONG_PHASE", "Wait for lobby preparation.");
        this.adapter.demoJoin?.(s);
      } else if (kind === "demo_finish") {
        if (s.phase !== "in_game")
          throw new ProtocolError("WRONG_PHASE", "The demo is not in game.");
        this.adapter.demoFinish?.();
      } else {
        if (s.phase !== "awaiting_ready" || !s.verified)
          throw new ProtocolError(
            "NOT_VERIFIED",
            "Participants must be verified before readiness.",
          );
        if (kind === "lane") {
          if (command.lane !== s.setup.lane)
            throw new ProtocolError(
              "LANE_REQUIRED",
              "Confirm the lane this session was requested with.",
            );
          s.confirmedLane = command.lane;
        } else if (kind === "ready") {
          s.playerReady = true;
          this.playerSeen = this.now();
        } else s.hostReady = true;
        s.revision++;
        if (s.playerReady && s.hostReady)
          this.change(
            s,
            "starting",
            "Readiness confirmed. Starting demo champion select.",
          );
      }
      s.commandIds.push(command.commandId);
      this.persist();
      return structuredClone(s);
    });
  }
  operatorAvailability(ready: boolean) {
    return this.run(() => {
      this.available = ready;
      const s = this.current();
      if (
        !ready &&
        s &&
        ["awaiting_ready", "starting"].includes(s.phase) &&
        !s.startIssued
      ) {
        s.hostReady = false;
        s.playerReady = false;
        this.change(
          s,
          "awaiting_ready",
          "Host paused. Confirm readiness again after it resumes.",
        );
      }
      this.persist();
      return this.status();
    });
  }
  acknowledgeRecovery() {
    return this.run(() => {
      if (!this.observation.connected || !this.observation.idle)
        throw new ProtocolError(
          "STATE_UNKNOWN",
          "The simulator must be connected and idle before releasing the recovery lock.",
        );
      this.recoveryRequired = false;
      this.persist();
      return this.status();
    });
  }
  private verify(
    s: Session,
    participants: Session["participants"],
    checkChampions = false,
  ) {
    const host = participants.find((p) => p.name === this.observation.hostName);
    const player = participants.find((p) => p.name === s.playerName);
    if (
      participants.length !== 2 ||
      !host ||
      !player ||
      host.id === player.id ||
      ![100, 200].includes(host.team) ||
      ![100, 200].includes(player.team) ||
      host.team === player.team
    )
      return false;
    if (
      checkChampions &&
      (host.champion !== s.setup.opponent || player.champion !== s.setup.player)
    )
      return false;
    return true;
  }
  tick() {
    return this.run(async () => {
      const s = this.current();
      try {
        this.observation = await this.adapter.observe(s);
      } catch {
        this.observation = {
          ...this.observation,
          connected: false,
          idle: false,
          opponentAvailable: false,
          error: "Simulator observation failed.",
        };
      }
      if (!s) return this.status();
      if (terminal(s.phase)) return this.status();
      const limit =
        s.phase === "starting"
          ? 120000
          : s.phase === "champion_select"
            ? 300000
            : s.phase === "loading"
              ? 180000
              : ["preparing_lobby", "waiting_for_player"].includes(s.phase)
                ? 600000
                : undefined;
      if (limit && this.now() - s.updatedAt >= limit) {
        this.recoveryRequired = s.startIssued;
        s.errorCode = "SESSION_TIMEOUT";
        s.error =
          "Session timed out. Check the Bot Host before requesting again.";
        this.change(s, "failed", s.error);
        return this.status();
      }
      if (!this.observation.connected) {
        if (s.startIssued) this.recoveryRequired = true;
        s.error = this.observation.error ?? "Simulator disconnected.";
        s.playerReady = false;
        s.hostReady = false;
        this.change(s, "failed", s.error);
        await this.adapter.cancel(s);
        return this.status();
      }
      if (
        this.now() - this.playerSeen > 8000 &&
        s.playerReady &&
        ["awaiting_ready", "starting"].includes(s.phase)
      ) {
        s.playerReady = false;
        if (!s.startIssued)
          this.change(
            s,
            "awaiting_ready",
            "Player disconnected. Confirm readiness again after reconnecting.",
          );
        else {
          this.recoveryRequired = true;
          s.error = "Player disconnected while starting. Check the Bot Host.";
          this.change(s, "failed", s.error);
        }
        return this.status();
      }
      if (
        s.phase === "awaiting_ready" &&
        s.verified &&
        this.available &&
        !this.recoveryRequired &&
        !s.hostReady
      ) {
        s.hostReady = true;
        s.revision++;
        this.persist();
      }
      if (
        s.phase === "awaiting_ready" &&
        this.now() - s.updatedAt >= READY_MS
      ) {
        s.playerReady = false;
        s.hostReady = false;
        this.change(
          s,
          "canceled",
          "Ready check expired. Request another session when ready.",
        );
        return this.status();
      }
      if (s.phase === "requested") {
        this.change(s, "preparing_lobby", "Preparing the simulated lobby.");
        try {
          await this.adapter.prepare(s);
        } catch (error) {
          s.error =
            error instanceof ProtocolError
              ? error.message
              : "Lobby preparation failed.";
          s.errorCode =
            error instanceof ProtocolError ? error.code : "INTERNAL_ERROR";
          this.change(s, "failed", s.error);
        }
      } else if (
        [
          "preparing_lobby",
          "waiting_for_player",
          "verifying_lobby",
          "awaiting_ready",
        ].includes(s.phase)
      ) {
        if (
          this.observation.phase !== "Lobby" &&
          this.observation.phase !== "None"
        ) {
          s.error = "The simulator left the expected lobby before readiness.";
          this.recoveryRequired = true;
          this.change(s, "failed", s.error);
          return this.status();
        }
        const lobby = this.observation.lobby;
        if (
          !lobby ||
          lobby.name !== s.lobby.name ||
          !lobby.custom ||
          lobby.mapId !== 11
        ) {
          if (s.phase !== "preparing_lobby") {
            s.error = "The expected practice lobby changed.";
            this.change(s, "failed", s.error);
          }
          return this.status();
        }
        const changed =
          JSON.stringify(s.participants) !== JSON.stringify(lobby.participants);
        s.participants = lobby.participants;
        if (s.phase === "preparing_lobby")
          this.change(s, "waiting_for_player", "Join the simulated lobby.");
        else if (
          s.phase === "waiting_for_player" &&
          lobby.participants.length >= 2
        )
          this.change(
            s,
            "verifying_lobby",
            "Verifying both players and opposite teams.",
          );
        else if (s.phase === "verifying_lobby") {
          if (!this.verify(s, lobby.participants)) {
            s.error =
              "Expected exactly the player and host on opposite teams. Correct the lobby and request again.";
            this.change(s, "failed", s.error);
          } else {
            s.verified = true;
            s.hostReady =
              this.available &&
              this.observation.connected &&
              this.observation.opponentAvailable &&
              !this.recoveryRequired;
            this.change(
              s,
              "awaiting_ready",
              "Participants verified. Confirm readiness to proceed.",
            );
          }
        } else if (s.phase === "awaiting_ready" && changed) {
          s.playerReady = false;
          s.hostReady = false;
          s.verified = false;
          s.confirmedLane = undefined;
          this.change(
            s,
            "verifying_lobby",
            "Lobby changed. Readiness cleared; verifying again.",
          );
        }
      } else if (s.phase === "starting") {
        // Re-read the participants immediately before issuing the single start intent.
        const lobby = this.observation.lobby;
        if (
          !s.startIssued &&
          (!s.verified ||
            !lobby ||
            lobby.name !== s.lobby.name ||
            !lobby.custom ||
            lobby.mapId !== 11 ||
            !this.verify(s, lobby.participants))
        ) {
          s.error = "Lobby changed before start.";
          this.change(s, "failed", s.error);
          return this.status();
        }
        if (!s.startIssued) {
          s.startIssued = true;
          this.persist(); // Commit before the side effect. Never retry an uncertain start.
          try {
            await this.adapter.start(s);
          } catch (error) {
            this.recoveryRequired = true;
            s.errorCode =
              error instanceof ProtocolError
                ? error.code
                : "LOBBY_START_UNCERTAIN";
            s.error =
              error instanceof ProtocolError
                ? error.message
                : "Start outcome unknown. Check the Bot Host before retrying.";
            this.change(s, "failed", s.error);
          }
        } else if (this.observation.phase === "ChampSelect")
          this.change(s, "champion_select", "Simulating champion select.");
      } else if (s.phase === "champion_select") {
        if (
          this.observation.phase === "GameStart" ||
          this.observation.phase === "InProgress"
        ) {
          if (!this.verify(s, this.observation.selectedChampions ?? [], true)) {
            this.recoveryRequired = true;
            s.error =
              "Champion selection could not be verified: expected the requested champions on opposite teams.";
            this.change(s, "failed", s.error);
          } else
            this.change(
              s,
              "loading",
              "Champions verified. Loading the demo match.",
            );
        } else if (
          this.observation.phase === "None" ||
          this.observation.phase === "Lobby"
        ) {
          s.error =
            "Champion select ended without starting the requested match.";
          this.change(s, "failed", s.error);
        }
      } else if (
        s.phase === "loading" &&
        this.observation.phase === "InProgress"
      ) {
        s.gameStartedAt = this.now();
        this.change(s, "in_game", "Demo match in progress.");
      } else if (s.phase === "in_game") {
        s.elapsed = Math.floor(
          (this.now() - (s.gameStartedAt ?? this.now())) / 1000,
        );
        if (this.observation.phase === "EndOfGame")
          this.change(s, "completed", "Session completed.");
        else if (this.observation.phase !== "InProgress") {
          this.recoveryRequired = true;
          s.error = "Unexpected match state. Check the Bot Host.";
          this.change(s, "failed", s.error);
        }
      }
      return this.status();
    });
  }
}
