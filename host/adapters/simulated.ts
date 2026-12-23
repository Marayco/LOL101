import type { SimulatorObservation, Session } from "../../shared/protocol";
import type { MatchAdapter } from "./types";
/** Host-side match simulator. The browser only displays its state; it never drives it. */
export class SimulatedMatchAdapter implements MatchAdapter {
  readonly mode = "demo" as const;
  connected = true;
  opponentAvailable = true;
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
  async observe(session?: Session): Promise<SimulatorObservation> {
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
            name: "Bot Host",
            id: "demo-host",
            team: 200,
            champion: session.setup.opponent,
          },
          ...(this.joined
            ? [
                {
                  name: this.unexpectedPlayer
                    ? "Unexpected player"
                    : session.playerName,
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
      opponentAvailable: this.opponentAvailable,
      idle: age < 0 || phase === "EndOfGame",
      hostName: "Bot Host",
      phase,
      ...(session && this.now() - this.preparedAt >= 1000
        ? {
            lobby: {
              name: session.lobby.name,
              custom: true,
              mapId: 11,
              participants,
            },
          }
        : {}),
      selectedChampions: participants,
      ...(!this.connected ? { error: "Simulator connection lost." } : {}),
    };
  }
}
