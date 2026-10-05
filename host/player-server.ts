import { ReviewCompletionLog } from "./review-completions";
import { CompletedDatasets } from "./completed-datasets";
import { reviewCatalog } from "./review-catalog";
import {
  DATASET_BODY_LIMIT,
  datasetUploadSchema,
  datasetReceiptSchema,
} from "../shared/completed-dataset";
import http from "node:http";
import type { PlayerLeague } from "./player-league";
import { readFileSync, existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join, resolve, extname } from "node:path";
import { z } from "zod";
import { botProgressSchema } from "../shared/bot-progress";
import { remoteCall, validatePairing, type Pairing } from "./security";
import { makePairing, localRoot, writePrivate } from "./config";
import { body, json, jsonText, failure, withinRoot } from "./http";
import { diagnosticError, type DiagnosticEvent } from "../shared/diagnostics";
import { discoverTrustedHost } from "./discovery";
import { ReviewInbox } from "./review-inbox";
import { reviewInboxSchema, REVIEW_PACKET_LIMIT } from "../shared/review-inbox";
import {
  ProtocolError,
  sessionRequestSchema,
  commandSchema,
  type ConnectionStatus,
  type HostStatus,
  type PlayerAccount,
  playerSelectionSchema,
  cleanupStateSchema,
} from "../shared/protocol";
/** Loopback-only UI gateway: browser never handles an LCU secret or sends requests to League. */
export async function createPlayerServer(
  role: "Player" | "Bot Host" = "Player",
  port = role === "Player" ? 4174 : 4175,
  demo = false,
  operatorUrl?: string,
  options: {
    playerLeague?: PlayerLeague;
    assetsDir?: string;
    dataDir?: string;
    onDiagnostic?: (event: DiagnosticEvent) => void;
    discover?: typeof discoverTrustedHost;
    autoPair?: () => Promise<Pairing | undefined>;
    localMatchActive?: () => boolean;
    localRestartReady?: () => boolean;
  } = {},
) {
  const file = join(options.dataDir ?? localRoot, "player", "pairing.json");
  const assetsRoot = resolve(options.assetsDir ?? "dist");
  const reviews = new ReviewInbox(
    join(options.dataDir ?? localRoot, "bot", "verification", "inbox"),
  );
  const completions = new ReviewCompletionLog(
    join(reviews.root, "..", "completions"),
    reviews,
  );
  const devPort = z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .parse(process.env.ONE01_DEMO_UI_PORT ?? 5173);
  const datasets = new CompletedDatasets(
    join(reviews.root, "..", "completed-datasets"),
    reviews,
    completions,
  );
  let playerLeague: NonNullable<ConnectionStatus["playerLeague"]> = {
    phase: "idle",
  };
  let joining: Promise<void> | undefined;
  let selecting: Promise<void> | undefined;
  let lastPregame: string | undefined;
  let playerAccount: PlayerAccount | undefined = options.playerLeague?.account
    ? { phase: "checking" }
    : undefined;
  let openingLeague: Promise<void> | undefined;
  let accountGeneration = 0;
  let inspectedAccount: string | undefined;
  let inspectingPlayer = false;
  let checkingAccount = false,
    nextAccountCheck = 0;
  const checkAccount = async () => {
    if (
      !options.playerLeague?.account ||
      role !== "Player" ||
      openingLeague ||
      checkingAccount ||
      Date.now() < nextAccountCheck
    )
      return;
    const generation = accountGeneration;
    checkingAccount = true;
    nextAccountCheck = Date.now() + 3000;
    try {
      const account = await options.playerLeague.account();
      if (
        account.phase === "ready" &&
        account.riotId !== inspectedAccount &&
        options.playerLeague.inspect &&
        !inspectingPlayer
      ) {
        inspectingPlayer = true;
        void options.playerLeague
          .inspect()
          .then((capabilities) => {
            record({ event: "player_capabilities", ...capabilities });
            inspectedAccount = account.riotId;
          })
          .catch(() => {})
          .finally(() => {
            inspectingPlayer = false;
          });
      }
      if (
        !openingLeague &&
        generation === accountGeneration &&
        (account.phase === "ready" || playerAccount?.phase !== "error")
      )
        playerAccount = account;
    } catch {
      if (
        !openingLeague &&
        generation === accountGeneration &&
        playerAccount?.phase !== "error"
      )
        playerAccount = {
          phase: "unavailable",
          error: "Windows League account is unavailable.",
        };
    } finally {
      checkingAccount = false;
    }
  };

  let pendingMutations = 0;
  let datasetTransfers = 0;
  let restarting = false;
  let lastConnection: string | undefined;
  let lastSession: string | undefined;
  let lastPlayerState: string | undefined;
  let lastPracticeActive = false;
  const record = (event: DiagnosticEvent) => {
    try {
      options.onDiagnostic?.(event);
    } catch {
      /* Diagnostics never break coordination. */
    }
  };
  const selectChampion = (host: HostStatus) => {
    if (
      role !== "Player" ||
      selecting ||
      closed ||
      restarting ||
      options.localMatchActive?.() ||
      !pairing ||
      host.mode !== "live" ||
      host.session?.phase !== "champion_select" ||
      !options.playerLeague?.prepareChampion
    )
      return;
    const trusted = pairing,
      generation = pairingGeneration;
    selecting = options.playerLeague
      .prepareChampion(host, async () => {
        if (
          closed ||
          restarting ||
          pairing !== trusted ||
          pairingGeneration !== generation
        )
          throw new ProtocolError(
            "PREGAME_CONTEXT",
            "Connection changed. Automatic selection stopped.",
          );
        return remoteCall<HostStatus>(trusted, "/v1/status");
      })
      .then(async (pregame) => {
        if (closed || pairing !== trusted || pairingGeneration !== generation)
          return;
        playerLeague = {
          ...playerLeague,
          sessionId: host.session!.id,
          pregame,
        };
        const key = JSON.stringify(pregame);
        if (key !== lastPregame) {
          record({
            event:
              pregame.phase === "error" ? "request_failed" : "pregame_setup",
            operation: "other",
            side: "player",
            champion: pregame.champion,
            rank: host.session?.setup.rank,
            errorStep: pregame.errorStep,
            pregamePhase: pregame.phase,
            runesVerified: pregame.runesVerified,
            runeTemporary: pregame.runeTemporary,
            runeIssue: pregame.runeIssue,
            lanePreference: pregame.lanePreference,
            keystone: pregame.keystone as DiagnosticEvent["keystone"],
            ...(pregame.errorCode
              ? diagnosticError({
                  code: pregame.errorCode,
                  httpStatus: pregame.httpStatus,
                })
              : {}),
          });
          lastPregame = key;
        }
        if (pregame.phase === "locked" || pregame.phase === "error") {
          const report = playerSelectionSchema.safeParse(
            pregame.phase === "locked"
              ? {
                  phase: "locked",
                  champion: pregame.champion,
                  gameId: pregame.gameId,
                  runesVerified: pregame.runesVerified,
                }
              : {
                  phase: "error",
                  champion: pregame.champion,
                  errorCode: pregame.errorCode,
                },
          );
          if (
            report.success &&
            JSON.stringify(host.session?.playerSelection) !==
              JSON.stringify(report.data)
          ) {
            const fresh = await remoteCall<HostStatus>(trusted, "/v1/status");
            if (
              closed ||
              pairing !== trusted ||
              pairingGeneration !== generation ||
              fresh.session?.id !== host.session?.id ||
              fresh.session?.phase !== "champion_select"
            )
              return;
            await remoteCall(
              trusted,
              `/v1/sessions/${host.session!.id}/player-selection`,
              "POST",
              report.data,
            );
          }
        }
      })
      .catch((error) => {
        // An offline host pauses automation. Reconnection resumes through the same local state.
        if (error instanceof ProtocolError && error.code === "PREGAME_OFFLINE")
          return;
        record({
          event: "request_failed",
          operation: "other",
          ...diagnosticError(error),
        });
      })
      .finally(() => {
        selecting = undefined;
      });
  };
  let cleaning: Promise<void> | undefined;
  const cleanupPlayer = (host: HostStatus) => {
    if (
      role !== "Player" ||
      !options.playerLeague?.cleanup ||
      !pairing ||
      closed ||
      restarting ||
      options.localMatchActive?.() ||
      cleaning ||
      selecting ||
      joining ||
      host.mode !== "live" ||
      !host.session?.cleanup ||
      !["failed", "canceled"].includes(host.session.phase) ||
      host.session.cleanup.player.phase === "left"
    )
      return;
    const trusted = pairing,
      generation = pairingGeneration,
      id = host.session.id;
    cleaning = options.playerLeague
      .cleanup(host, async () => {
        if (closed || pairing !== trusted || pairingGeneration !== generation)
          throw new ProtocolError("CLEANUP_CONTEXT", "Connection changed.");
        return remoteCall<HostStatus>(trusted, "/v1/status");
      })
      .then(async (result) => {
        const state = cleanupStateSchema.parse(result);
        if (closed || pairing !== trusted || pairingGeneration !== generation)
          return;
        const fresh = await remoteCall<HostStatus>(trusted, "/v1/status");
        if (
          fresh.session?.id !== id ||
          !["failed", "canceled"].includes(fresh.session.phase)
        )
          return;
        if (
          JSON.stringify(fresh.session.cleanup?.player) !==
          JSON.stringify(state)
        ) {
          record({
            event: "session_cleanup",
            side: "player",
            cleanupPhase: state.phase,
            cleanupOperation: state.operation,
            ...(state.code
              ? diagnosticError({
                  code: state.code,
                  httpStatus: state.httpStatus,
                })
              : {}),
          });
          await remoteCall(
            trusted,
            `/v1/sessions/${id}/player-cleanup`,
            "POST",
            state,
          );
        }
        if (state.phase === "left")
          playerLeague = { sessionId: id, phase: "idle" };
      })
      .catch((error) =>
        record({
          event: "request_failed",
          operation: "cancel",
          ...diagnosticError(error),
        }),
      )
      .finally(() => {
        cleaning = undefined;
      });
  };
  const observe = (status: ConnectionStatus) => {
    if (status.reachable && status.host)
      lastPracticeActive = Boolean(
        status.host.session &&
        !["completed", "canceled", "failed"].includes(
          status.host.session.phase,
        ),
      );
    const data = {
      paired: status.paired,
      reachable: status.reachable,
      ...(status.host
        ? {
            mode: status.host.mode,
            leagueConnected: status.host.league.connected,
            vexAvailable: status.host.league.vexAvailable,
            hostReady: status.host.ready,
          }
        : {}),
    };
    const connectionKey = JSON.stringify(data);
    if (connectionKey !== lastConnection) {
      if (status.paired)
        record({
          event: status.reachable ? "host_connected" : "host_disconnected",
          ...data,
        });
      lastConnection = connectionKey;
    }
    const session = status.host?.session;
    const bot = status.host?.league.pregame;
    const gameplay = status.host?.league.gameplay;
    const gameplayKey = gameplay
      ? `${gameplay.phase}:${gameplay.errorCode ?? ""}`
      : "";
    if (gameplay && gameplayKey !== lastGameplay) {
      record({
        event: "bot_state",
        botPhase: gameplay.phase,
        botAction: gameplay.lastAction,
        ...(gameplay.errorCode
          ? diagnosticError({ code: gameplay.errorCode })
          : {}),
      });
      lastGameplay = gameplayKey;
    }
    const hostCleanup = session?.cleanup?.host;
    if (hostCleanup && JSON.stringify(hostCleanup) !== lastHostCleanup) {
      record({
        event: "session_cleanup",
        side: "host",
        cleanupPhase: hostCleanup.phase,
        cleanupOperation: hostCleanup.operation,
        ...(hostCleanup.code
          ? diagnosticError({
              code: hostCleanup.code,
              httpStatus: hostCleanup.httpStatus,
            })
          : {}),
      });
      lastHostCleanup = JSON.stringify(hostCleanup);
    }
    if (bot && JSON.stringify(bot) !== lastBotPregame) {
      record({
        event: "pregame_setup",
        side: "host",
        champion: bot.champion,
        rank: session?.setup.rank,
        errorStep: bot.errorStep,
        pregamePhase: bot.phase,
        runesVerified: bot.runesVerified,
        runeTemporary: bot.runeTemporary,
        runeIssue: bot.runeIssue,
        lanePreference: bot.lanePreference,
        keystone: bot.keystone as DiagnosticEvent["keystone"],
        ...(bot.errorCode
          ? diagnosticError({ code: bot.errorCode, httpStatus: bot.httpStatus })
          : {}),
      });
      lastBotPregame = JSON.stringify(bot);
    }
    const localLeague = {
      accountPhase: status.playerAccount?.phase,
      joinPhase: status.playerLeague?.phase,
    };
    const localKey = JSON.stringify(localLeague);
    if (
      localKey !== lastPlayerState &&
      (localLeague.accountPhase || localLeague.joinPhase)
    )
      record({ event: "player_league", ...localLeague });
    lastPlayerState = localKey;
    const sessionKey = session
      ? `${session.id}:${session.phase}:${session.confirmedLane}:${session.hostReady}:${session.playerReady}`
      : undefined;
    if (session && sessionKey !== lastSession)
      record({
        event:
          session.phase === "failed" && lastSession
            ? "session_failed"
            : "session_phase",
        phase: session.phase,
        historical:
          !lastSession &&
          ["completed", "canceled", "failed"].includes(session.phase),
        botReady: session.hostReady,
        laneConfirmed: session.confirmedLane === "Mid",
        ...(session.errorCode
          ? diagnosticError({ code: session.errorCode })
          : {}),
        ...data,
      });
    lastSession = sessionKey;
  };
  let lastBotPregame: string | undefined;
  let lastGameplay: string | undefined;
  let lastHostCleanup: string | undefined;
  let pairing: Pairing | undefined =
    role === "Bot Host"
      ? makePairing(operatorUrl, true)
      : demo
        ? makePairing(operatorUrl)
        : existsSync(file) && JSON.parse(readFileSync(file, "utf8"))
          ? validatePairing(JSON.parse(readFileSync(file, "utf8")))
          : undefined;
  let discovering = false,
    nextDiscovery = 0,
    pairingGeneration = 0,
    closed = false;
  // A deliberate Unpair persists as null and disables initial enrollment.
  let autoPairStopped = existsSync(file) && !pairing;
  let enrolling = false,
    nextEnrollment = 0;
  let enrollmentError: string | undefined;
  const enroll = async () => {
    if (
      role !== "Player" ||
      !options.autoPair ||
      pairing ||
      autoPairStopped ||
      enrolling ||
      closed ||
      restarting ||
      Date.now() < nextEnrollment
    )
      return;
    enrolling = true;
    nextEnrollment = Date.now() + 15000;
    const generation = pairingGeneration;
    try {
      const received = await options.autoPair();
      if (!received) {
        enrollmentError =
          "Connect private GitHub access in App updates to find your Mac automatically.";
        return;
      }
      const candidate = validatePairing(received);
      try {
        await remoteCall(candidate, "/v1/status");
      } catch {
        const addresses = await (options.discover ?? discoverTrustedHost)(
          candidate,
        );
        let connected = false;
        for (const url of addresses) {
          const relocated = validatePairing({ ...candidate, url });
          try {
            await remoteCall(relocated, "/v1/status");
            candidate.url = relocated.url;
            connected = true;
            break;
          } catch {
            /* Only the authenticated pinned Mac may enroll. */
          }
        }
        if (!connected) {
          enrollmentError =
            "Mac host unavailable. Leave launch.command open on the same local network.";
          return;
        }
      }
      if (
        closed ||
        restarting ||
        autoPairStopped ||
        pairing ||
        generation !== pairingGeneration
      )
        return;
      writePrivate(file, candidate);
      pairing = candidate;
      enrollmentError = undefined;
      pairingGeneration++;
      record({ event: "pairing_changed", paired: true });
    } catch {
      enrollmentError =
        "Automatic connection unavailable. Check private GitHub access and the Mac host.";
      /* No secrets or upstream GitHub errors reach the renderer. */
    } finally {
      enrolling = false;
    }
  };
  const rediscover = async () => {
    if (
      role !== "Player" ||
      !pairing ||
      discovering ||
      Date.now() < nextDiscovery ||
      closed ||
      restarting
    )
      return;
    discovering = true;
    nextDiscovery = Date.now() + 15000;
    const saved = pairing,
      generation = pairingGeneration;
    try {
      const addresses = await (options.discover ?? discoverTrustedHost)(saved);
      for (const url of addresses) {
        if (
          closed ||
          generation !== pairingGeneration ||
          pairing !== saved ||
          restarting
        )
          return;
        const candidate = validatePairing({ ...saved, url });
        try {
          await remoteCall(candidate, "/v1/status");
          if (
            closed ||
            generation !== pairingGeneration ||
            pairing !== saved ||
            restarting
          )
            return;
          writePrivate(file, candidate);
          pairing = candidate;
          return;
        } catch {
          /* Discovery cannot replace the pinned HTTPS trust check. */
        }
      }
    } catch {
      /* Offline/firewalled LAN discovery is optional. */
    } finally {
      discovering = false;
    }
  };
  const server = http.createServer(
    { requestTimeout: 5000, headersTimeout: 5000 },
    async (req, res) => {
      let mutation = false;
      try {
        if (req.method === "POST" && req.url?.startsWith("/api/")) {
          if (restarting)
            throw new ProtocolError(
              "RESTARTING",
              "101 is restarting for an update.",
              409,
            );
          pendingMutations++;
          mutation = true;
        }
        const allowedHosts = [
          `127.0.0.1:${req.socket.localPort}`,
          `localhost:${req.socket.localPort}`,
          `127.0.0.1:${devPort}`,
          `localhost:${devPort}`,
        ];
        if (!allowedHosts.includes(req.headers.host ?? ""))
          throw new ProtocolError(
            "INVALID_HOST",
            "This UI is available only on loopback.",
            403,
          );
        const path = new URL(req.url ?? "/", "http://localhost").pathname;
        if (path.startsWith("/api/")) {
          if (
            req.headers["x-101-client"] !== "protocol-v1" ||
            (req.headers.origin &&
              ![
                `http://127.0.0.1:${devPort}`,
                `http://localhost:${devPort}`,
                `http://127.0.0.1:${req.socket.localPort}`,
                `http://localhost:${req.socket.localPort}`,
              ].includes(req.headers.origin))
          )
            throw new ProtocolError(
              "INVALID_ORIGIN",
              "Use the local 101 app.",
              403,
            );
          if (
            req.method === "POST" &&
            options.localMatchActive?.() &&
            [
              "/api/v1/sessions",
              "/api/player/join-lobby",
              "/api/player/open-league",
            ].includes(path)
          )
            throw new ProtocolError(
              "TEACHING_ACTIVE",
              "Finish your Vex teaching match first.",
              409,
            );
          if (req.method === "GET" && path === "/api/connection") {
            if (!pairing) void enroll();
            let status: ConnectionStatus = {
              role,
              paired: Boolean(pairing),
              automaticPairing: Boolean(options.autoPair && !autoPairStopped),
              reachable: false,
              hostUrl: pairing?.url,
              ...(!pairing && !autoPairStopped && enrollmentError
                ? { error: enrollmentError }
                : {}),
            };
            if (pairing)
              try {
                status = {
                  ...status,
                  host: await remoteCall<HostStatus>(pairing, "/v1/status"),
                  reachable: true,
                };
              } catch (error) {
                void rediscover();
                status.error =
                  "Host unreachable or authentication failed. Check the Mac host and pairing.";
                if (
                  lastConnection !==
                  JSON.stringify({ paired: status.paired, reachable: false })
                )
                  record({
                    event: "request_failed",
                    operation: "status_poll",
                    ...diagnosticError(error),
                  });
              }
            if (role === "Player") {
              void checkAccount();
              if (status.host) {
                selectChampion(status.host);
                cleanupPlayer(status.host);
              }
              status.playerLeague = playerLeague;
              status.playerAccount = playerAccount;
            }
            observe(status);
            json(res, status);
            return;
          }
          if (req.method === "GET" && path === "/api/verify/inbox") {
            if (role === "Bot Host") {
              json(res, {
                state: "connected",
                reviews: await reviewCatalog(reviews, datasets),
              });
              return;
            }
            if (!pairing) {
              json(res, { state: "unpaired", reviews: [] });
              return;
            }
            try {
              json(
                res,
                reviewInboxSchema.parse(
                  await remoteCall(pairing, "/v1/verify/inbox"),
                ),
              );
            } catch {
              void rediscover();
              json(res, { state: "offline", reviews: [] });
            }
            return;
          }
          if (req.method === "POST" && path === "/api/verify/completions") {
            const value = await body(req);
            if (role === "Bot Host") {
              json(res, await completions.record(value));
              return;
            }
            if (!pairing)
              throw new ProtocolError(
                "NOT_PAIRED",
                "Connect the Mac Host to confirm completed batches.",
                409,
              );
            json(
              res,
              await remoteCall(
                pairing,
                "/v1/verify/completions",
                "POST",
                value,
              ),
            );
            return;
          }
          if (req.method === "POST" && path === "/api/verify/datasets") {
            if (datasetTransfers >= 2)
              throw new ProtocolError(
                "REVIEW_DATASET_BUSY",
                "Another completed review is syncing. Retry safely later.",
                503,
              );
            datasetTransfers++;
            try {
              const value = datasetUploadSchema.parse(
                await body(req, DATASET_BODY_LIMIT),
              );
              if (role === "Bot Host") {
                json(res, await datasets.accept(value));
                return;
              }
              if (!pairing)
                throw new ProtocolError(
                  "NOT_PAIRED",
                  "Connect the Mac Host to sync completed answers.",
                  409,
                );
              const trusted = pairing,
                generation = pairingGeneration;
              const accepted = datasetReceiptSchema.parse(
                await remoteCall(
                  trusted,
                  "/v1/verify/datasets",
                  "POST",
                  value,
                  {
                    timeoutMs: 30000,
                  },
                ),
              );
              if (pairing !== trusted || pairingGeneration !== generation)
                throw new ProtocolError(
                  "PAIRING_CHANGED",
                  "Connection changed. Retry to check acceptance with the paired Mac.",
                  409,
                );
              json(res, accepted);
              return;
            } finally {
              datasetTransfers--;
            }
          }
          const reviewRoute = path.match(
            /^\/api\/verify\/reviews\/([a-f0-9]{64})$/,
          );
          if (req.method === "GET" && reviewRoute) {
            if (role === "Bot Host") {
              jsonText(res, await reviews.packetText(reviewRoute[1]));
              return;
            }
            if (!pairing)
              throw new ProtocolError(
                "NOT_PAIRED",
                "Connect to the Mac Host to receive new reviews.",
                409,
              );
            jsonText(
              res,
              await remoteCall<string>(
                pairing,
                `/v1/verify/reviews/${reviewRoute[1]}`,
                "GET",
                undefined,
                {
                  maxBytes: REVIEW_PACKET_LIMIT,
                  timeoutMs: 30000,
                  rawJSON: true,
                },
              ),
            );
            return;
          }
          if (req.method === "GET" && path === "/api/bot/progress") {
            if (role !== "Bot Host")
              throw new ProtocolError(
                "OPERATOR_REQUIRED",
                "Vex progress is local to the Mac",
                403,
              );
            const file = join(
              options.dataDir ?? localRoot,
              "bot",
              "progress.json",
            );
            if (!existsSync(file)) {
              json(res, { version: 1, matches: [] });
              return;
            }
            if ((await stat(file)).size > 3_000_000)
              throw new ProtocolError(
                "INVALID_PROGRESS",
                "Vex progress file is too large",
                500,
              );
            json(
              res,
              botProgressSchema.parse(JSON.parse(await readFile(file, "utf8"))),
            );
            return;
          }
          if (req.method === "GET" && path === "/api/bot/frame") {
            if (role !== "Bot Host")
              throw new ProtocolError(
                "OPERATOR_REQUIRED",
                "Game view is local to the Mac",
                403,
              );
            const file = join(options.dataDir ?? localRoot, "bot", "frame.jpg");
            try {
              if (Date.now() - (await stat(file)).mtimeMs > 5000)
                throw new Error("Stale capture");
              const data = await readFile(file);
              res.writeHead(200, {
                "Content-Type": "image/jpeg",
                "Cache-Control": "no-store",
                "Content-Length": data.length,
              });
              res.end(data);
            } catch {
              throw new ProtocolError(
                "NOT_FOUND",
                "Vex capture unavailable",
                404,
              );
            }
            return;
          }
          if (req.method === "GET" && path === "/api/pairing-code") {
            if (role !== "Bot Host")
              throw new ProtocolError(
                "OPERATOR_REQUIRED",
                "Copy pairing on the Mac Bot Host.",
                403,
              );
            json(res, {
              code:
                "101pair-" +
                Buffer.from(JSON.stringify(makePairing(operatorUrl))).toString(
                  "base64url",
                ),
            });
            return;
          }
          if (req.method === "POST" && path === "/api/pair") {
            if (role !== "Player")
              throw new ProtocolError("ROLE", "Pair from the Player app.", 403);
            const { code } = z
              .object({ code: z.string().max(16000) })
              .strict()
              .parse(await body(req));
            if (!code.startsWith("101pair-"))
              throw new ProtocolError(
                "INVALID_PAIRING",
                "Paste the pairing code generated on the Mac.",
                400,
              );
            let candidate: Pairing;
            try {
              candidate = validatePairing(
                JSON.parse(Buffer.from(code.slice(8), "base64url").toString()),
              );
            } catch {
              throw new ProtocolError(
                "INVALID_PAIRING",
                "Invalid pairing code.",
                400,
              );
            }
            await remoteCall(candidate, "/v1/status");
            pairing = candidate;
            autoPairStopped = false;
            pairingGeneration++;
            writePrivate(file, pairing);
            record({ event: "pairing_changed", paired: true });
            json(res, { paired: true });
            return;
          }
          if (req.method === "POST" && path === "/api/unpair") {
            autoPairStopped = true;
            pairing = undefined;
            pairingGeneration++;
            writePrivate(file, null);
            record({ event: "pairing_changed", paired: false });
            json(res, { paired: false });
            return;
          }
          if (req.method === "POST" && path === "/api/player/open-league") {
            z.object({})
              .strict()
              .parse(await body(req));
            if (role !== "Player" || !options.playerLeague?.open)
              throw new ProtocolError(
                "WINDOWS_REQUIRED",
                "Open League from the Windows Player app.",
              );
            if (!openingLeague) {
              accountGeneration++;
              playerAccount = { phase: "opening" };
              openingLeague = options.playerLeague
                .open()
                .then((account) => {
                  playerAccount = account;
                })
                .catch((error) => {
                  playerAccount = {
                    phase: "error",
                    error:
                      error instanceof ProtocolError
                        ? error.message
                        : "League could not open. Check Riot Client.",
                  };
                  record({
                    event: "request_failed",
                    operation: "other",
                    ...diagnosticError(error),
                  });
                })
                .finally(() => {
                  openingLeague = undefined;
                });
            }
            json(res, playerAccount, 202);
            return;
          }
          if (!pairing)
            throw new ProtocolError(
              "NOT_PAIRED",
              "Pair with a Mac host first.",
              409,
            );
          if (req.method === "POST" && path === "/api/player/join-lobby") {
            if (role !== "Player" || !options.playerLeague)
              throw new ProtocolError(
                "WINDOWS_REQUIRED",
                "Use Join lobby in the Windows Player app.",
              );
            const { sessionId } = z
              .object({ sessionId: z.uuid() })
              .strict()
              .parse(await body(req));
            if (joining) {
              if (playerLeague.sessionId !== sessionId)
                throw new ProtocolError(
                  "JOIN_BUSY",
                  "Another join is still finishing.",
                );
              json(res, playerLeague);
              return;
            }
            const trusted = pairing;
            // Reserve synchronously before awaiting the host: parallel HTTP clicks cannot race.
            joining = Promise.resolve();
            playerLeague = { sessionId, phase: "opening" };
            try {
              const host = await remoteCall<HostStatus>(trusted, "/v1/status");
              if (
                host.session?.id !== sessionId ||
                host.mode !== "live" ||
                host.session.phase !== "waiting_for_player"
              )
                throw new ProtocolError(
                  "LOBBY_UNAVAILABLE",
                  "The session is no longer waiting for a player.",
                );
              playerLeague = { sessionId, phase: "opening" };
              joining = options.playerLeague
                .join(
                  host,
                  async () => {
                    if (closed || pairing !== trusted)
                      throw new ProtocolError(
                        "JOIN_CANCELED",
                        "Connection changed. Join canceled.",
                      );
                    return remoteCall<HostStatus>(trusted, "/v1/status");
                  },
                  (phase) => {
                    playerLeague = { sessionId, phase };
                  },
                )
                .then(() => {
                  playerLeague = { sessionId, phase: "joined" };
                })
                .catch((error) => {
                  playerLeague = {
                    sessionId,
                    phase: "error",
                    error:
                      error instanceof ProtocolError
                        ? error.message
                        : "Windows League could not join. Check League and try again.",
                  };
                  record({
                    event: "request_failed",
                    operation: "other",
                    ...diagnosticError(error),
                  });
                })
                .finally(() => {
                  joining = undefined;
                });
              json(res, playerLeague, 202);
              return;
            } catch (error) {
              joining = undefined;
              playerLeague = {
                sessionId,
                phase: "error",
                error: "The Mac lobby could not be reached. Try again.",
              };
              throw error;
            }
          }
          const route = path.slice(4);
          if (route.startsWith("/operator/") && role !== "Bot Host")
            throw new ProtocolError(
              "OPERATOR_REQUIRED",
              "Use the Bot Host app on the Mac.",
              403,
            );
          if (
            req.method !== "POST" ||
            !/^\/(v1\/sessions(?:\/[a-f0-9-]{36}\/(lane|ready|cancel|demo_join|demo_finish))?|operator\/(availability|recovery|demo\/connection|sessions\/[a-f0-9-]{36}\/(host_ready|private_lobby)))$/.test(
              route,
            )
          )
            throw new ProtocolError(
              "NOT_FOUND",
              "Operation not supported.",
              404,
            );
          let payload = await body(req);
          if (
            role === "Player" &&
            route.endsWith("/ready") &&
            options.playerLeague?.prepareLane
          ) {
            const command = commandSchema.parse(payload);
            const trusted = pairing;
            const host = await remoteCall<HostStatus>(trusted, "/v1/status");
            if (
              host.mode === "live" &&
              host.session?.phase === "awaiting_ready" &&
              route === `/v1/sessions/${host.session.id}/ready` &&
              !host.session.commandIds.includes(command.commandId)
            )
              await options.playerLeague.prepareLane(host, async () => {
                if (closed || pairing !== trusted)
                  throw new ProtocolError(
                    "PREGAME_CONTEXT",
                    "Connection changed.",
                  );
                return remoteCall<HostStatus>(trusted, "/v1/status");
              });
          }
          if (route === "/v1/sessions" && options.playerLeague?.account) {
            const host = await remoteCall<HostStatus>(pairing, "/v1/status");
            if (host.mode === "live") {
              const request = sessionRequestSchema.parse(payload);
              const account = await options.playerLeague.account();
              playerAccount = account;
              if (account.phase !== "ready" || !account.riotId)
                throw new ProtocolError(
                  "PLAYER_LEAGUE_OFFLINE",
                  "Open League and sign in before requesting a session.",
                );
              if (
                account.champions?.phase !== "ready" ||
                !account.champions.owned.includes(request.setup.player)
              )
                throw new ProtocolError(
                  "CHAMPION_UNAVAILABLE",
                  `${request.setup.player} is not available on the signed-in Player account. Choose an available champion.`,
                );
              payload = { ...request, playerRiotId: account.riotId };
            }
          }
          json(res, await remoteCall(pairing, route, "POST", payload));
          return;
        }
        if (req.method !== "GET")
          throw new ProtocolError("NOT_FOUND", "Not found.", 404);
        const root = assetsRoot;
        const asset = resolve(root, "." + path);
        if (!withinRoot(root, asset))
          throw new ProtocolError("NOT_FOUND", "Not found.", 404);
        const target =
          existsSync(asset) && extname(asset)
            ? asset
            : join(root, "index.html");
        const content = await readFile(target);
        const mime: Record<string, string> = {
          ".html": "text/html",
          ".js": "text/javascript",
          ".css": "text/css",
          ".png": "image/png",
          ".jpg": "image/jpeg",
          ".svg": "image/svg+xml",
          ".woff2": "font/woff2",
          ".woff": "font/woff",
        };
        res.writeHead(200, {
          "Content-Type": mime[extname(target)] ?? "application/octet-stream",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy":
            "default-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
        });
        res.end(content);
      } catch (error) {
        if (req.url?.startsWith("/api/") && req.method === "POST") {
          const path = new URL(req.url, "http://localhost").pathname;
          const tail = path.split("/").pop();
          const operation =
            path === "/api/v1/sessions"
              ? "request"
              : [
                    "pair",
                    "unpair",
                    "ready",
                    "cancel",
                    "demo_join",
                    "demo_finish",
                  ].includes(tail ?? "")
                ? (tail as DiagnosticEvent["operation"])
                : "other";
          record({
            event: "request_failed",
            operation,
            ...diagnosticError(error),
            ...(error instanceof Error && error.name === "ZodError"
              ? { code: "INVALID_REQUEST" as const }
              : {}),
          });
        }
        failure(res, error);
      } finally {
        if (mutation) pendingMutations--;
      }
    },
  );
  server.on("close", () => {
    closed = true;
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  return {
    server,
    async practiceActive() {
      if (
        pendingMutations ||
        joining ||
        openingLeague ||
        selecting ||
        cleaning ||
        restarting
      )
        return true;
      if (!pairing) return false;
      try {
        const host = await remoteCall<HostStatus>(pairing, "/v1/status");
        lastPracticeActive = Boolean(
          host.session &&
          !["completed", "canceled", "failed"].includes(host.session.phase),
        );
        return lastPracticeActive;
      } catch {
        // Teaching owns a Windows-local match. An offline Mac alone must not block it.
        // A known active practice or local mutation still reserves League; preflight also verifies local None.
        return lastPracticeActive;
      }
    },
    // An idle local teaching client can restart without an online Mac. Preserve the remote-session
    // guard otherwise, including a previously observed active practice.
    async canRestart() {
      if (
        pendingMutations ||
        joining ||
        openingLeague ||
        selecting ||
        cleaning ||
        restarting ||
        options.localMatchActive?.()
      )
        return false;
      restarting = true;
      if (!pairing) return true;
      try {
        const host = await remoteCall<HostStatus>(pairing, "/v1/status");
        const safe =
          !host.session ||
          ["completed", "canceled", "failed"].includes(host.session.phase);
        if (!safe) restarting = false;
        return safe;
      } catch {
        if (options.localRestartReady?.() && !lastPracticeActive) return true;
        restarting = false;
        return false;
      }
    },
  };
}
