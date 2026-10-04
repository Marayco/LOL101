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
    playerRiotId: z.string().trim().min(1).max(80),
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
export const playerSelectionSchema = z.discriminatedUnion("phase", [
  z
    .object({
      phase: z.literal("locked"),
      champion: championSchema,
      gameId: z.number().int().positive(),
      runesVerified: z.literal(true),
    })
    .strict(),
  z
    .object({
      phase: z.literal("error"),
      champion: championSchema,
      errorCode: z.enum([
        "CHAMPION_CONFLICT",
        "CHAMPION_UNAVAILABLE",
        "PICK_REJECTED",
        "PICK_UNCERTAIN",
        "RUNES_REJECTED",
        "RUNES_UNCERTAIN",
        "RUNES_UNSUPPORTED",
        "PREGAME_CONTEXT",
        "PLAYER_ACCOUNT",
        "PREGAME_UNSUPPORTED",
        "INTERNAL_ERROR",
      ]),
    })
    .strict(),
]);
export type PlayerSelection = z.infer<typeof playerSelectionSchema>;
export const cleanupStateSchema = z
  .object({
    phase: z.enum(["pending", "left", "error"]),
    httpStatus: z.number().int().min(0).max(599).optional(),
    operation: z
      .enum([
        "lobby_leave",
        "champion_select_quit",
        "game_exit",
        "return_lobby",
      ])
      .optional(),
    code: z
      .enum([
        "CLEANUP_OFFLINE",
        "CLEANUP_CONTEXT",
        "CLEANUP_UNSUPPORTED",
        "CLEANUP_REJECTED",
        "CLEANUP_UNCERTAIN",
      ])
      .optional(),
  })
  .strict();
export type CleanupState = z.infer<typeof cleanupStateSchema>;
export interface ChampionInventory {
  phase: "ready" | "loading" | "unavailable";
  owned: Setup["player"][];
  available: Setup["player"][];
}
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
  riotId: string;
  id: string;
  team: number;
  champion?: string;
}
export interface PregameStatus {
  phase: "waiting" | "runes" | "picking" | "locked" | "error";
  champion: Setup["player"];
  runePlan?: string;
  keystone?: string;
  runesVerified?: boolean;
  runeTemporary?: boolean;
  runeIssue?: "unavailable" | "invalid" | "styles" | "perks" | "none";
  gameId?: number;
  lanePreference?: "applied" | "unsupported";
  error?: string;
  errorCode?: string;
  httpStatus?: number;
  errorStep?:
    | "client_phase"
    | "private_lobby"
    | "account"
    | "local_player"
    | "rune_create"
    | "rune_update"
    | "rune_activate"
    | "rune_verify";
}
export interface Session {
  id: string;
  requestId: string;
  setup: Setup;
  playerRiotId: string;
  phase: SessionPhase;
  revision: number;
  createdAt: number;
  updatedAt: number;
  readyRemaining?: number;
  gameStartedAt?: number;
  elapsed: number;
  lobby: { name: string; password: string; partyId?: string };
  participants: Participant[];
  confirmedLane?: Setup["lane"];
  playerReady: boolean;
  hostReady: boolean;
  privateConfirmed: boolean;
  verified: boolean;
  startIssued: boolean;
  hostRiotId?: string;
  leagueGameId?: number;
  cleanup?: { host: CleanupState; player: CleanupState };
  playerSelection?: PlayerSelection;
  message: string;
  error?: string;
  errorCode?: string;
  commandIds: string[];
}
export interface LeagueObservation {
  connected: boolean;
  vexAvailable: boolean;
  champions?: ChampionInventory;
  championSelectGameId?: number;
  idle: boolean;
  hostRiotId?: string;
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
    partyId?: string;
    custom: boolean;
    mapId: number;
    configuration?: {
      queueId: number;
      gameMode: string;
      teamSize: number;
      spectatorPolicy: string;
    };
    participants: Participant[];
  };
  selectedChampions?: Participant[];
  pregame?: PregameStatus;
  gameplay?: BotGameplayStatus;
  error?: string;
  capabilities: {
    observe: boolean;
    createLobby: boolean;
    startLobby: boolean;
    championSelect: boolean;
    combatAI: boolean;
  };
}
const shadowAction = z.enum([
  "idle",
  "right",
  "Q",
  "W",
  "E",
  "R",
  "A",
  "B",
  "S",
]);
export const botShadowSchema = z
  .object({
    model: z.literal("vex-baseline-001"),
    mode: z.literal("shadow-only"),
    phase: z.enum(["disabled", "loading", "waiting", "observing", "failed"]),
    loaded: z.boolean(),
    guard: z.string().max(80),
    action: shadowAction.optional(),
    point: z
      .tuple([z.number().min(0).max(1), z.number().min(0).max(1)])
      .optional(),
    requestProbability: z.number().min(0).max(1).optional(),
    spaceProbability: z.number().min(0).max(1).optional(),
    controllerAction: z.string().max(30).nullable().optional(),
    controllerReason: z.string().max(180).optional(),
    frameAgeMs: z.number().nonnegative().optional(),
    inferenceMs: z.number().nonnegative().optional(),
    inferenceMedianMs: z.number().nonnegative().optional(),
    inferenceP95Ms: z.number().nonnegative().optional(),
    latencyMedianMs: z.number().nonnegative().optional(),
    latencyP95Ms: z.number().nonnegative().optional(),
    decisionHz: z.number().min(0).max(6).optional(),
    workerRssMb: z.number().nonnegative().optional(),
    memoryPressure: z.number().int().nonnegative().optional(),
    memoryPreflight: z.boolean().optional(),
    droppedFrames: z.number().int().nonnegative(),
    captureTiming: z.literal("native_estimate").optional(),
    fixedHistoryAction: shadowAction.optional(),
    historyDelta: z.number().min(0).max(1).optional(),
    screenDelta: z.number().min(0).max(1).optional(),
  })
  .strict();
export const botGameplaySchema = z
  .object({
    phase: z.enum([
      "idle",
      "waiting",
      "unavailable",
      "paused",
      "dead",
      "leveling",
      "shopping",
      "recovering",
      "stuck",
      "recovering_movement",
      "walking_mid",
      "retreating",
      "recalling",
      "trading",
      "spacing",
      "farming",
    ]),
    detail: z.string().max(180),
    profile: z.literal("Iron").optional(),
    permissions: z
      .object({ accessibility: z.boolean(), screenRecording: z.boolean() })
      .optional(),
    errorCode: z
      .enum([
        "BOT_PLATFORM",
        "BOT_DEPENDENCIES",
        "BOT_PERMISSIONS",
        "BOT_FOCUS",
        "BOT_GAME_PAUSED",
        "BOT_VISION",
        "BOT_OBSERVATION",
        "BOT_SHOP_UNVERIFIED",
        "BOT_RUNTIME",
        "BOT_INPUT_LISTENER",
        "BOT_GEOMETRY",
        "BOT_STATUS",
      ])
      .optional(),
    health: z.number().min(0).max(100).optional(),
    mana: z.number().min(0).max(100).optional(),
    cs: z.number().int().nonnegative().nullable().optional(),
    gold: z.number().nonnegative().optional(),
    items: z.array(z.string().max(80)).max(7).optional(),
    lastAction: z
      .enum([
        "move_map",
        "move_screen",
        "attack",
        "cast",
        "summoner",
        "upgrade",
        "recall",
        "item",
        "buy",
      ])
      .nullable()
      .optional(),
    visionConfidence: z.number().min(0).max(1).optional(),
    captureFps: z.number().min(0).max(60).optional(),
    perceptionFps: z.number().min(0).max(60).optional(),
    shadow: botShadowSchema.optional(),
    passive: z
      .object({
        doom: z.enum(["ready", "cooling_down", "unknown"]),
        charge: z.number().min(0).max(1).optional(),
        gloom: z.literal("unknown"),
        confidence: z.number().min(0).max(1),
      })
      .strict()
      .optional(),
  })
  .strict();
export type BotGameplayStatus = z.infer<typeof botGameplaySchema>;
export interface HostStatus {
  reviewOnly?: boolean;
  protocolVersion: 1;
  hostId: string;
  role: "Bot Host";
  mode: "demo" | "live";
  league: LeagueObservation;
  available: boolean;
  ready: boolean;
  recoveryRequired: boolean;
  playerConnected?: boolean;
  session?: Session;
  revision: number;
}
export interface PlayerAccount {
  phase: "checking" | "opening" | "ready" | "unavailable" | "error";
  riotId?: string;
  champions?: ChampionInventory;
  error?: string;
}
export interface ConnectionStatus {
  role: "Player" | "Bot Host";
  paired: boolean;
  automaticPairing?: boolean;
  reachable: boolean;
  hostUrl?: string;
  host?: HostStatus;
  error?: string;
  playerAccount?: PlayerAccount;
  playerLeague?: {
    sessionId?: string;
    phase: "idle" | "opening" | "joining" | "joined" | "error";
    error?: string;
    pregame?: PregameStatus;
  };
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
