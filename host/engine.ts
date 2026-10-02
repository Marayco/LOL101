import { randomUUID, randomBytes } from "node:crypto";
import {
  ProtocolError,
  terminal,
  type Session,
  type SessionRequest,
  type Command,
  type HostStatus,
  type LeagueObservation,
  type PlayerSelection,
  type CleanupState,
} from "../shared/protocol";
import { practiceLobby } from "./lobby-policy";
import type { LeagueAdapter } from "./adapters/types";
// Numeric UUID fragments can be rejected by League's lobby-name validation.
// Keep a deterministic request suffix using letters, separate from the secret password.
export function privateLobbyName(requestId: string) {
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
export class HostEngine {
  private sessions: Session[];
  private available: boolean;
  private recoveryRequired: boolean;
  private playerSeen = 0;
  private observation: LeagueObservation = {
    connected: false,
    vexAvailable: false,
    idle: false,
    phase: "Unknown",
    capabilities: {
      observe: false,
      createLobby: false,
      startLobby: false,
      championSelect: false,
      combatAI: false,
    },
  };
  private serial: Promise<unknown> = Promise.resolve();
  constructor(
    readonly adapter: LeagueAdapter,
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
        "Host restarted during a session. Inspect League before releasing the recovery lock.";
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
    if (["canceled", "failed"].includes(phase) && this.adapter.cleanup) {
      s.playerReady = false;
      s.hostReady = false;
      s.cleanup ??= {
        host: { phase: "pending" },
        player: { phase: "pending" },
      };
      this.recoveryRequired = true;
    }
    this.persist();
  }
  private async cleanupSession(s: Session) {
    if (!this.adapter.cleanup || !["failed", "canceled"].includes(s.phase))
      return;
    s.cleanup ??= { host: { phase: "pending" }, player: { phase: "pending" } };
    if (s.cleanup.host.phase !== "left") {
      let state: CleanupState;
      try {
        state = await this.adapter.cleanup(s);
      } catch {
        state = { phase: "pending", code: "CLEANUP_OFFLINE" };
      }
      if (JSON.stringify(state) !== JSON.stringify(s.cleanup.host)) {
        s.cleanup.host = state;
        s.revision++;
      }
      this.observation = await this.adapter.observe(s);
    }
    if (
      s.cleanup.host.phase === "left" &&
      s.cleanup.player.phase === "left" &&
      this.observation.connected &&
      this.observation.idle
    ) {
      this.recoveryRequired = false;
      if (s.phase === "canceled")
        s.message =
          "Session canceled. Both computers left the private session.";
    }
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
      league: this.observation,
      available: this.available,
      ready:
        this.available &&
        this.observation.connected &&
        this.observation.vexAvailable &&
        this.observation.idle &&
        !this.recoveryRequired &&
        (!session ||
          (terminal(session.phase) &&
            (!session.cleanup ||
              (session.cleanup.host.phase === "left" &&
                session.cleanup.player.phase === "left")))),
      recoveryRequired: this.recoveryRequired,
      session: session
        ? {
            ...session,
            readyRemaining:
              session.phase === "awaiting_ready"
                ? Math.max(
                    0,
                    Math.ceil(
                      ((this.adapter.mode === "demo" ? 15000 : 120000) -
                        (this.now() - session.updatedAt)) /
                        1000,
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
          existing.playerRiotId !== request.playerRiotId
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
            ? "Host recovery must be confirmed on the Mac."
            : "The host is not ready for another session.",
        );
      if (this.adapter.mode === "live" && request.setup.opponent !== "Vex")
        throw new ProtocolError(
          "DEMO_ONLY",
          "Vex is the only supported live opponent.",
        );
      if (request.setup.rank !== "Iron")
        throw new ProtocolError(
          "IRON_ONLY",
          "Only the experimental Iron preset is available.",
        );
      if (this.adapter.mode === "live" && request.setup.lane !== "Mid")
        throw new ProtocolError(
          "MID_ONLY",
          "Live Vex practice currently supports Mid lane. Choose Mid.",
        );
      if (
        this.adapter.mode === "live" &&
        !/^[^#]+#[^#]+$/.test(request.playerRiotId)
      )
        throw new ProtocolError(
          "PLAYER_ID_REQUIRED",
          "Enter the expected player Riot ID, including #tag.",
        );
      if (request.playerRiotId === this.observation.hostRiotId)
        throw new ProtocolError(
          "SAME_ACCOUNT",
          "Player and host must use different League accounts.",
        );
      const s: Session = {
        id: randomUUID(),
        requestId: request.requestId,
        setup: request.setup,
        playerRiotId: request.playerRiotId,
        phase: "requested",
        revision: 1,
        createdAt: this.now(),
        updatedAt: this.now(),
        elapsed: 0,
        lobby: {
          name: privateLobbyName(request.requestId),
          password: randomBytes(9).toString("base64url"),
        },
        participants: [],
        playerReady: false,
        hostReady: false,
        privateConfirmed: this.adapter.mode === "demo",
        verified: false,
        startIssued: false,
        hostRiotId: this.observation.hostRiotId,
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
      | "lane"
      | "ready"
      | "cancel"
      | "host_ready"
      | "private_lobby"
      | "demo_join"
      | "demo_finish",
    command: Command & { lane?: Session["setup"]["lane"] },
    operator = false,
  ) {
    return this.run(async () => {
      const s = this.sessions.find((s) => s.id === id);
      if (!s || s.id !== this.current()?.id)
        throw new ProtocolError("NO_SESSION", "Session not found.", 404);
      if (s.commandIds.includes(command.commandId)) return structuredClone(s);
      if ((kind === "host_ready" || kind === "private_lobby") && !operator)
        throw new ProtocolError(
          "OPERATOR_REQUIRED",
          "Only the local Bot Host can confirm this step.",
          403,
        );
      if (kind.startsWith("demo_") && this.adapter.mode !== "demo")
        throw new ProtocolError(
          "DEMO_ONLY",
          "This operation exists only on the simulated host.",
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
        this.now() - s.updatedAt >=
          (this.adapter.mode === "demo" ? 15000 : 120000)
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
        await this.cleanupSession(s);
      } else if (kind === "cancel") {
        const inMatch = [
          "starting",
          "champion_select",
          "loading",
          "in_game",
        ].includes(s.phase);
        s.playerReady = false;
        s.hostReady = false;
        this.change(
          s,
          "canceled",
          this.adapter.cleanup
            ? "Leaving the private League session on both computers."
            : inMatch && this.adapter.mode === "live"
              ? "Coordination canceled. The League match is not stopped."
              : "Session canceled.",
        );
        if (this.adapter.cleanup) await this.cleanupSession(s);
        else await this.adapter.cancel(s);
      } else if (kind === "private_lobby") {
        if (s.phase !== "preparing_lobby")
          throw new ProtocolError(
            "WRONG_PHASE",
            "Lobby preparation is not pending.",
          );
        s.privateConfirmed = true;
        s.revision++;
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
          if (
            command.lane !== s.setup.lane ||
            (this.adapter.mode === "live" && command.lane !== "Mid")
          )
            throw new ProtocolError(
              "LANE_REQUIRED",
              "Choose Mid lane for this practice session.",
            );
          s.confirmedLane = command.lane;
        } else if (kind === "ready") {
          if (this.adapter.mode === "live" && !s.hostReady)
            throw new ProtocolError(
              "NOT_VERIFIED",
              "Wait for Vex's rune setup before confirming readiness.",
            );
          // Mid is the fixed live practice configuration, not a second checkbox.
          if (this.adapter.mode === "live") s.confirmedLane = "Mid";
          s.playerReady = true;
          this.playerSeen = this.now();
        } else s.hostReady = true;
        s.revision++;
        if (s.playerReady && s.hostReady)
          this.change(
            s,
            "starting",
            this.adapter.mode === "live"
              ? "Starting private champion select."
              : "Readiness confirmed. Starting demo champion select.",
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
  reportPlayerSelection(id: string, selection: PlayerSelection) {
    return this.run(async () => {
      const s = this.current();
      if (
        !s ||
        s.id !== id ||
        s.phase !== "champion_select" ||
        !s.privateConfirmed ||
        !s.verified ||
        !s.startIssued ||
        !s.playerReady ||
        !s.hostReady
      )
        throw new ProtocolError(
          "PREGAME_CONTEXT",
          "Player selection no longer belongs to an active verified private session.",
        );
      if (selection.champion !== s.setup.player)
        throw new ProtocolError(
          "CHAMPION_CONFLICT",
          "Selection report does not match the requested champion.",
        );
      if (
        selection.phase === "locked" &&
        (this.observation.phase !== "ChampSelect" ||
          selection.gameId !== this.observation.championSelectGameId)
      )
        throw new ProtocolError(
          "PREGAME_CONTEXT",
          "Player lock belongs to a different champion-select game.",
        );
      if (JSON.stringify(s.playerSelection) === JSON.stringify(selection))
        return structuredClone(s);
      s.playerSelection = selection;
      if (selection.phase === "error") {
        s.errorCode = selection.errorCode;
        s.error =
          selection.errorCode === "CHAMPION_CONFLICT"
            ? `A different player champion was locked. Expected ${s.setup.player}; Vex will not lock.`
            : `Player setup failed (${selection.errorCode}); Vex will not lock.`;
        this.recoveryRequired = true;
        this.change(s, "failed", s.error);
        await this.cleanupSession(s);
      } else {
        s.revision++;
        this.persist();
      }
      return structuredClone(s);
    });
  }
  reportPlayerCleanup(id: string, cleanup: CleanupState) {
    return this.run(async () => {
      const s = this.current();
      if (
        !s ||
        s.id !== id ||
        !["failed", "canceled"].includes(s.phase) ||
        !this.adapter.cleanup
      )
        throw new ProtocolError(
          "CLEANUP_CONTEXT",
          "Cleanup does not belong to the current ended session.",
        );
      s.cleanup ??= {
        host: { phase: "pending" },
        player: { phase: "pending" },
      };
      if (JSON.stringify(s.cleanup.player) !== JSON.stringify(cleanup)) {
        s.cleanup.player = cleanup;
        s.revision++;
      }
      await this.cleanupSession(s);
      return structuredClone(s);
    });
  }
  acknowledgeRecovery() {
    return this.run(() => {
      if (!this.observation.connected || !this.observation.idle)
        throw new ProtocolError(
          "STATE_UNKNOWN",
          "League must be connected and idle before releasing the recovery lock.",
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
    const host = participants.find(
      (p) => p.riotId === this.observation.hostRiotId,
    );
    const player = participants.find((p) => p.riotId === s.playerRiotId);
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
      try {
        const s = this.current();
        try {
          this.observation = await this.adapter.observe(s);
        } catch {
          this.observation = {
            ...this.observation,
            connected: false,
            idle: false,
            vexAvailable: false,
            error: "League observation failed.",
          };
        }
        if (!s) return this.status();
        if (terminal(s.phase)) {
          await this.cleanupSession(s);
          return this.status();
        }
        if (
          s.startIssued &&
          this.observation.championSelectGameId &&
          !s.leagueGameId
        ) {
          s.leagueGameId = this.observation.championSelectGameId;
          this.persist();
        }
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
            "Session timed out. Inspect League before requesting again.";
          this.change(s, "failed", s.error);
          return this.status();
        }
        if (!this.observation.connected) {
          if (s.startIssued) this.recoveryRequired = true;
          s.error = this.observation.error ?? "League disconnected.";
          s.playerReady = false;
          s.hostReady = false;
          this.change(s, "failed", s.error);
          if (this.adapter.mode === "demo") await this.adapter.cancel(s);
          return this.status();
        }
        if (
          !s.startIssued &&
          !this.observation.vexAvailable &&
          this.adapter.mode === "live"
        ) {
          s.error = "Vex is no longer available on the host account.";
          this.change(s, "failed", s.error);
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
            s.error =
              "Player disconnected while starting. Inspect League on the Mac.";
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
          if (this.adapter.prepareReady) {
            const setup = await this.adapter.prepareReady(s);
            this.observation.pregame = setup;
            if (setup.phase === "error") {
              s.errorCode = setup.errorCode;
              s.error =
                setup.error ?? "Vex rune setup failed before champion select.";
              this.change(s, "failed", s.error);
              return this.status();
            }
            if (setup.runesVerified) {
              s.hostReady = true;
              s.revision++;
              this.persist();
            }
          } else {
            s.hostReady = true;
            s.revision++;
            this.persist();
          }
        }
        if (
          s.phase === "awaiting_ready" &&
          this.now() - s.updatedAt >=
            (this.adapter.mode === "demo" ? 15000 : 120000)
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
          this.change(
            s,
            "preparing_lobby",
            this.adapter.mode === "live"
              ? "Creating the private Summoner’s Rift lobby on the Mac."
              : "Preparing simulated private lobby.",
          );
          try {
            const prepared = await this.adapter.prepare(s);
            if (prepared?.privateConfirmed === true) {
              s.privateConfirmed = true;
              this.persist();
            }
          } catch (error) {
            if (
              error instanceof ProtocolError &&
              error.code === "LOBBY_CREATE_UNCERTAIN"
            )
              this.recoveryRequired = true;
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
            s.error =
              "League left the expected lobby before readiness. Inspect the Mac client.";
            this.recoveryRequired = true;
            this.change(s, "failed", s.error);
            return this.status();
          }
          const lobby = this.observation.lobby;
          if (
            !lobby ||
            lobby.name !== s.lobby.name ||
            !lobby.custom ||
            lobby.mapId !== 11 ||
            (this.adapter.mode === "live" && !practiceLobby(lobby)) ||
            !s.privateConfirmed
          ) {
            if (s.phase !== "preparing_lobby") {
              s.error = "The expected private Summoner’s Rift lobby changed.";
              this.change(s, "failed", s.error);
            }
            return this.status();
          }
          if (lobby.partyId && s.lobby.partyId !== lobby.partyId) {
            s.lobby.partyId = lobby.partyId;
            this.persist();
          }
          const changed =
            JSON.stringify(s.participants) !==
            JSON.stringify(lobby.participants);
          s.participants = lobby.participants;
          if (s.phase === "preparing_lobby")
            this.change(
              s,
              "waiting_for_player",
              "Join the private lobby from the Windows League client.",
            );
          else if (
            s.phase === "waiting_for_player" &&
            lobby.participants.length >= 2
          )
            this.change(
              s,
              "verifying_lobby",
              "Verifying both accounts and opposite teams.",
            );
          else if (s.phase === "verifying_lobby") {
            if (!this.verify(s, lobby.participants)) {
              s.error =
                "Expected exactly the player and host on opposite teams. Correct the lobby and request again.";
              this.change(s, "failed", s.error);
            } else {
              s.verified = true;
              if (this.adapter.mode === "live") s.confirmedLane = "Mid";
              s.hostReady =
                !this.adapter.prepareReady &&
                this.available &&
                this.observation.connected &&
                this.observation.vexAvailable &&
                !this.recoveryRequired;
              this.change(
                s,
                "awaiting_ready",
                "Participants verified. Confirm readiness to proceed.",
              );
            }
          } else if (s.phase === "awaiting_ready" && changed) {
            s.playerSelection = undefined;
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
              !s.privateConfirmed ||
              !lobby ||
              lobby.name !== s.lobby.name ||
              !lobby.custom ||
              lobby.mapId !== 11 ||
              (this.adapter.mode === "live" &&
                (!practiceLobby(lobby) ||
                  s.confirmedLane !== "Mid" ||
                  !s.hostReady ||
                  !this.available ||
                  this.observation.phase !== "Lobby")) ||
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
                  : "Start outcome unknown. Inspect the Mac client before retrying.";
              this.change(s, "failed", s.error);
            }
          } else if (this.observation.phase === "ChampSelect")
            this.change(
              s,
              "champion_select",
              "Applying runes and locking the requested champions.",
            );
        } else if (s.phase === "champion_select") {
          if (
            this.adapter.mode === "live" &&
            this.now() - this.playerSeen > 8000 &&
            this.observation.phase === "ChampSelect"
          )
            return this.status(); // Hold the last lock until the Player reconnects.
          if (
            this.observation.phase === "ChampSelect" &&
            this.adapter.prepareChampion
          ) {
            let pregame;
            try {
              pregame = await this.adapter.prepareChampion(s);
            } catch (error) {
              pregame = {
                phase: "error" as const,
                champion: s.setup.opponent,
                errorCode:
                  error instanceof ProtocolError
                    ? error.code
                    : "INTERNAL_ERROR",
                error:
                  error instanceof ProtocolError
                    ? error.message
                    : "Automatic champion setup failed.",
              };
            }
            this.observation.pregame = pregame;
            if (pregame.phase === "error") {
              s.errorCode = pregame.errorCode;
              s.error = pregame.error ?? "Automatic champion setup failed.";
              this.recoveryRequired = true;
              this.change(s, "failed", s.error);
            }
          } else if (
            this.observation.phase === "GameStart" ||
            this.observation.phase === "InProgress"
          ) {
            if (
              !this.verify(s, this.observation.selectedChampions ?? [], true)
            ) {
              this.recoveryRequired = true;
              s.error =
                "Champion selection could not be verified: expected Vex and the requested player champion on opposite teams.";
              this.change(s, "failed", s.error);
            } else
              this.change(
                s,
                "loading",
                "Champions verified. League is loading.",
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
          this.change(s, "in_game", "Private match in progress.");
        } else if (s.phase === "in_game") {
          s.elapsed = Math.floor(
            (this.now() - (s.gameStartedAt ?? this.now())) / 1000,
          );
          if (this.observation.phase === "EndOfGame")
            this.change(s, "completed", "Session completed.");
          else if (this.observation.phase !== "InProgress") {
            this.recoveryRequired = true;
            s.error = "Unexpected game state. Verify the result on the Mac.";
            this.change(s, "failed", s.error);
          }
        }
        return this.status();
      } finally {
        const session = this.current();
        const gameplay = this.adapter.control?.(
          session,
          this.available &&
            !this.recoveryRequired &&
            this.observation.connected &&
            this.observation.phase === "InProgress" &&
            this.playerSeen > 0 &&
            this.now() - this.playerSeen < 8000,
        );
        if (gameplay) this.observation.gameplay = gameplay;
      }
    });
  }
}
