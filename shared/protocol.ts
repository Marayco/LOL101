import { z } from "zod";
import { championKeys } from "./champion-ids";
export const PROTOCOL_VERSION = 1;
export const laneSchema = z.enum(["Top", "Mid", "Bottom", "Support"]);
export const rankSchema = z.enum([
  "Iron",
  "Bronze",
  "Silver",
  "Gold",
  "Platinum",
  "Emerald",
  "Diamond",
  "Master",
  "Grandmaster",
  "Challenger",
]);
export const championSchema = z.enum(championKeys);
export const setupSchema = z
  .object({
    lane: laneSchema,
    player: championSchema,
    opponent: championSchema,
    rank: rankSchema,
  })
  .strict();
export type Setup = z.infer<typeof setupSchema>;
export const sessionRequestSchema = z
  .object({
    requestId: z.uuid(),
    setup: setupSchema,
    playerName: z.string().trim().min(1).max(80),
  })
  .strict();
export type SessionRequest = z.infer<typeof sessionRequestSchema>;
export const commandSchema = z
  .object({ commandId: z.uuid(), revision: z.number().int().nonnegative() })
  .strict();
export const laneCommandSchema = commandSchema
  .extend({ lane: laneSchema })
  .strict();
export type Command = z.infer<typeof commandSchema>;
export type SessionPhase =
  | "requested"
  | "preparing_lobby"
  | "waiting_for_player"
  | "verifying_lobby"
  | "awaiting_ready"
  | "starting"
  | "champion_select"
  | "loading"
  | "in_game"
  | "completed"
  | "canceled"
  | "failed";
export const terminal = (phase: SessionPhase) =>
  ["completed", "canceled", "failed"].includes(phase);
export interface Participant {
  name: string;
  id: string;
  team: number;
  champion?: string;
}
export interface Session {
  id: string;
  requestId: string;
  setup: Setup;
  playerName: string;
  phase: SessionPhase;
  revision: number;
  createdAt: number;
  updatedAt: number;
  readyRemaining?: number;
  gameStartedAt?: number;
  elapsed: number;
  lobby: { name: string };
  participants: Participant[];
  confirmedLane?: Setup["lane"];
  playerReady: boolean;
  hostReady: boolean;
  verified: boolean;
  startIssued: boolean;
  hostName?: string;
  message: string;
  error?: string;
  errorCode?: string;
  commandIds: string[];
}
export interface SimulatorObservation {
  connected: boolean;
  opponentAvailable: boolean;
  idle: boolean;
  hostName?: string;
  phase:
    | "None"
    | "Lobby"
    | "ChampSelect"
    | "GameStart"
    | "InProgress"
    | "EndOfGame"
    | "Unknown";
  lobby?: {
    name: string;
    custom: boolean;
    mapId: number;
    participants: Participant[];
  };
  selectedChampions?: Participant[];
  error?: string;
}
export interface HostStatus {
  protocolVersion: 1;
  hostId: string;
  role: "Bot Host";
  mode: "demo";
  simulator: SimulatorObservation;
  available: boolean;
  ready: boolean;
  recoveryRequired: boolean;
  playerConnected?: boolean;
  session?: Session;
  revision: number;
}
export interface ConnectionStatus {
  role: "Player" | "Bot Host";
  paired: boolean;
  reachable: boolean;
  hostUrl?: string;
  host?: HostStatus;
  error?: string;
}
export class ProtocolError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 409,
  ) {
    super(message);
  }
}
