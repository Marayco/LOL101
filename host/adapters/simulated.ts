import type { LeagueObservation, Session } from "../../shared/protocol";
import type { LeagueAdapter } from "./types";
/** A separate host-side simulator; no browser timer controls League state. */
export class SimulatedLeagueAdapter implements LeagueAdapter {
  readonly mode = "demo" as const;
  connected = true;
  vexAvailable = true;
  startCount = 0;
  sameTeam = false;
  unexpectedPlayer = false;
  private preparedAt = 0;
  private startedAt?: number;
  private joined = false;
  private completed = false;
  constructor(private now = Date.now) {}
  async prepare() {
    this.preparedAt = this.now();
    this.joined = false;
    this.startedAt = undefined;
    this.completed = false;
  }
  demoJoin() {
    this.joined = true;
  }
  demoFinish() {
    this.completed = true;
  }
  async start() {
    this.startCount++;
    this.startedAt = this.now();
  }
  async cancel() {
    this.joined = false;
    this.startedAt = undefined;
    this.preparedAt = 0;
    this.completed = false;
  }
  async observe(session?: Session): Promise<LeagueObservation> {
    const age = this.startedAt === undefined ? -1 : this.now() - this.startedAt;
    const phase =
      age < 0
        ? this.preparedAt
          ? "Lobby"
          : "None"
        : this.completed || age >= 605000
          ? "EndOfGame"
          : age < 1800
            ? "ChampSelect"
            : age < 4000
              ? "GameStart"
              : "InProgress";
    const participants = session
      ? [
          {
            riotId: "Vex Host#101",
            id: "demo-host",
            team: 200,
            champion: session.setup.opponent,
          },
          ...(this.joined
            ? [
                {
                  riotId: this.unexpectedPlayer
                    ? "Unexpected#101"
                    : session.playerRiotId,
                  id: "demo-player",
                  team: this.sameTeam ? 200 : 100,
                  champion: session.setup.player,
                },
              ]
            : []),
        ]
      : [];
    return {
      connected: this.connected,
      vexAvailable: this.vexAvailable,
      idle: age < 0 || phase === "EndOfGame",
      hostRiotId: "Vex Host#101",
      phase,
      ...(session && this.now() - this.preparedAt >= 1000
        ? {
            lobby: {
              name: session.lobby.name,
              custom: true,
              mapId: 11,
              configuration: {
                queueId: 3100,
                gameMode: "CLASSIC",
                teamSize: 1,
                spectatorPolicy: "LobbyAllowed",
              },
              participants,
            },
          }
        : {}),
      selectedChampions: participants,
      capabilities: {
        observe: true,
        createLobby: true,
        startLobby: true,
        championSelect: true,
        combatAI: false,
      },
      ...(!this.connected
        ? { error: "Simulated League connection lost." }
        : {}),
    };
  }
}
