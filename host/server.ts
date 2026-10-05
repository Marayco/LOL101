import { ReviewCompletionLog } from "./review-completions";
import { CompletedDatasets } from "./completed-datasets";
import { reviewCatalog } from "./review-catalog";
import https from "node:https";
import { acquireHostLock } from "./lock";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { setupHost, localRoot } from "./config";
import { safeEqual, localAddress } from "./security";
import { json, jsonText, body, failure } from "./http";
import {
  commandSchema,
  laneCommandSchema,
  sessionRequestSchema,
  ProtocolError,
  playerSelectionSchema,
  cleanupStateSchema,
} from "../shared/protocol";
import { HostEngine, type Journal } from "./engine";
import { SimulatedLeagueAdapter } from "./adapters/simulated";
import { LiveLeagueAdapter } from "./adapters/league";
import type { LeagueAdapter } from "./adapters/types";
import { writePrivate } from "./config";
import { startDiscoveryResponder } from "./discovery";
import { X509Certificate } from "node:crypto";
import { ReviewInbox } from "./review-inbox";
export async function createHost(
  mode: "demo" | "live",
  listen = "127.0.0.1",
  port = 7443,
) {
  if (!localAddress(listen) || listen === "localhost")
    throw new Error("Bind to a literal loopback or private LAN address.");
  const releaseLock = acquireHostLock(mode);
  try {
    const config = setupHost();
    const reviews = new ReviewInbox(
      join(localRoot, "bot", "verification", "inbox"),
    );
    const completions = new ReviewCompletionLog(
      join(reviews.root, "..", "completions"),
      reviews,
    );
    const stateFile = join(localRoot, "host", `${mode}-journal.json`);
    const datasets = new CompletedDatasets(
      join(reviews.root, "..", "completed-datasets"),
      reviews,
      completions,
    );
    const journal = existsSync(stateFile)
      ? (JSON.parse(readFileSync(stateFile, "utf8")) as Journal)
      : undefined;
    const adapter: LeagueAdapter =
      mode === "demo" ? new SimulatedLeagueAdapter() : new LiveLeagueAdapter();
    const engine = new HostEngine(
      adapter,
      config.hostId,
      (j) => writePrivate(stateFile, j),
      journal,
    );
    await engine.tick();
    const server = https.createServer(
      {
        cert: readFileSync(config.certFile),
        key: readFileSync(config.keyFile),
        minVersion: "TLSv1.2",
        requestTimeout: 5000,
        headersTimeout: 5000,
      },
      async (req, res) => {
        try {
          const auth = req.headers.authorization ?? "";
          const operator = safeEqual(auth, `Bearer ${config.operatorToken}`);
          if (!operator && !safeEqual(auth, `Bearer ${config.playerToken}`))
            throw new ProtocolError(
              "UNAUTHORIZED",
              "Pair with this host before making requests.",
              401,
            );
          const path = new URL(req.url ?? "/", "https://localhost").pathname;
          if (path.startsWith("/operator/") && !operator)
            throw new ProtocolError(
              "OPERATOR_REQUIRED",
              "Only the local Bot Host can use this control.",
              403,
            );
          if (req.method === "GET" && path === "/v1/verify/inbox") {
            json(res, {
              state: "connected",
              reviews: await reviewCatalog(reviews, datasets),
            });
            return;
          }
          if (req.method === "POST" && path === "/v1/verify/completions") {
            json(res, await completions.record(await body(req)));
            return;
          }
          if (req.method === "POST" && path === "/v1/verify/datasets") {
            json(res, await datasets.receive(req));
            return;
          }
          const reviewRoute = path.match(
            /^\/v1\/verify\/reviews\/([a-f0-9]{64})$/,
          );
          if (req.method === "GET" && reviewRoute) {
            jsonText(res, await reviews.packetText(reviewRoute[1]));
            return;
          }
          if (req.method === "GET" && path === "/v1/status") {
            json(res, engine.status(!operator));
            return;
          }
          if (req.method === "POST" && path === "/v1/sessions") {
            json(
              res,
              await engine.request(sessionRequestSchema.parse(await body(req))),
              201,
            );
            return;
          }
          if (req.method === "POST" && path === "/operator/availability") {
            const value = z
              .object({ ready: z.boolean() })
              .strict()
              .parse(await body(req));
            json(res, await engine.operatorAvailability(value.ready));
            return;
          }
          if (req.method === "POST" && path === "/operator/recovery") {
            await body(req);
            json(res, await engine.acknowledgeRecovery());
            return;
          }
          const match = path.match(
            /^\/(v1|operator)\/sessions\/([a-f0-9-]{36})\/(lane|ready|cancel|host_ready|private_lobby|demo_join|demo_finish)$/,
          );
          const selectionRoute = path.match(
            /^\/v1\/sessions\/([a-f0-9-]{36})\/player-selection$/,
          );
          const cleanupRoute = path.match(
            /^\/v1\/sessions\/([a-f0-9-]{36})\/player-cleanup$/,
          );
          if (req.method === "POST" && cleanupRoute) {
            json(
              res,
              await engine.reportPlayerCleanup(
                cleanupRoute[1],
                cleanupStateSchema.parse(await body(req)),
              ),
            );
            return;
          }
          if (req.method === "POST" && selectionRoute) {
            json(
              res,
              await engine.reportPlayerSelection(
                selectionRoute[1],
                playerSelectionSchema.parse(await body(req)),
              ),
            );
            return;
          }
          if (req.method === "POST" && match) {
            if (
              (match[3] === "host_ready" || match[3] === "private_lobby") &&
              match[1] !== "operator"
            )
              throw new ProtocolError(
                "OPERATOR_REQUIRED",
                "Use the local Bot Host control.",
                403,
              );
            json(
              res,
              await engine.command(
                match[2],
                match[3] as Parameters<HostEngine["command"]>[1],
                (match[3] === "lane" ? laneCommandSchema : commandSchema).parse(
                  await body(req),
                ),
                operator,
              ),
            );
            return;
          }
          if (
            req.method === "POST" &&
            path === "/operator/demo/connection" &&
            adapter instanceof SimulatedLeagueAdapter
          ) {
            const value = z
              .object({ connected: z.boolean() })
              .strict()
              .parse(await body(req));
            adapter.connected = value.connected;
            await engine.tick();
            json(res, engine.status());
            return;
          }
          throw new ProtocolError("NOT_FOUND", "Operation not supported.", 404);
        } catch (error) {
          failure(res, error);
        }
      },
    );
    let ticking = false;
    const timer = setInterval(() => {
      if (ticking) return;
      ticking = true;
      void engine
        .tick()
        .catch(() => {})
        .finally(() => {
          ticking = false;
        });
    }, 500);
    server.on("close", () => {
      adapter.close?.();
      clearInterval(timer);
      releaseLock();
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", (error) => {
        clearInterval(timer);
        reject(error);
      });
      server.listen(port, listen, resolve);
    });
    if (listen !== "127.0.0.1" && listen !== "::1") {
      try {
        const fingerprint = new X509Certificate(
          readFileSync(config.certFile),
        ).fingerprint256
          .replaceAll(":", "")
          .toLowerCase();
        const discovery = await startDiscoveryResponder(
          fingerprint,
          (server.address() as { port: number }).port,
        );
        server.on("close", () => discovery.close());
      } catch {
        console.warn(
          "101 LAN rediscovery is unavailable. Saved pairing still works at this host address.",
        );
      }
    }
    return { server, engine, adapter, config };
  } catch (error) {
    releaseLock();
    throw error;
  }
}
