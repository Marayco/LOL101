import { ReviewCompletionLog } from "./review-completions";
import { CompletedDatasets } from "./completed-datasets";
/** Review delivery with existing trust, without constructing a League adapter or engine. */
import https from "node:https";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { X509Certificate } from "node:crypto";
import { z } from "zod";
import { localRoot } from "./config";
import { localAddress, safeEqual } from "./security";
import { json, jsonText, body, failure } from "./http";
import { ProtocolError, type HostStatus } from "../shared/protocol";
import { ReviewInbox } from "./review-inbox";
import { reviewCatalog } from "./review-catalog";
import { startDiscoveryResponder } from "./discovery";

export async function createReviewHost(
  listen: string,
  options: {
    root?: string;
    port?: number;
    discoveryPort?: number | false;
  } = {},
) {
  if (!localAddress(listen) || listen === "localhost")
    throw Error("Bind to a literal loopback or private LAN address.");
  const root = options.root ?? localRoot;
  // Deliberately never call setupHost: missing credentials require the existing setup flow.
  const config = z
    .object({
      hostId: z.string().uuid(),
      playerToken: z.string().regex(/^[a-f0-9]{64}$/),
      operatorToken: z.string().regex(/^[a-f0-9]{64}$/),
      certFile: z.string(),
      keyFile: z.string(),
    })
    .parse(JSON.parse(readFileSync(join(root, "host", "config.json"), "utf8")));
  const cert = readFileSync(config.certFile);
  const reviews = new ReviewInbox(join(root, "bot", "verification", "inbox"));
  const completions = new ReviewCompletionLog(
    join(reviews.root, "..", "completions"),
    reviews,
  );
  const status: HostStatus = {
    protocolVersion: 1,
    hostId: config.hostId,
    role: "Bot Host",
    mode: "live",
    reviewOnly: true,
    available: false,
    ready: false,
    recoveryRequired: false,
    revision: 0,
    league: {
      connected: false,
      vexAvailable: false,
      idle: false,
      phase: "Unknown",
      error: "Review delivery only. Practice is not running.",
      capabilities: {
        observe: false,
        createLobby: false,
        startLobby: false,
        championSelect: false,
        combatAI: false,
      },
    },
  };
  const datasets = new CompletedDatasets(
    join(reviews.root, "..", "completed-datasets"),
    reviews,
    completions,
  );
  const server = https.createServer(
    {
      cert,
      key: readFileSync(config.keyFile),
      minVersion: "TLSv1.2",
      requestTimeout: 5000,
      headersTimeout: 5000,
    },
    async (req, res) => {
      try {
        const auth = req.headers.authorization ?? "";
        if (
          !safeEqual(auth, `Bearer ${config.playerToken}`) &&
          !safeEqual(auth, `Bearer ${config.operatorToken}`)
        )
          throw new ProtocolError(
            "UNAUTHORIZED",
            "Pair with this host before making requests.",
            401,
          );
        const path = new URL(req.url ?? "/", "https://localhost").pathname;
        if (req.method === "GET" && path === "/v1/status")
          return json(res, status);
        if (req.method === "GET" && path === "/v1/verify/inbox")
          return json(res, {
            state: "connected",
            reviews: await reviewCatalog(reviews, datasets),
          });
        if (req.method === "POST" && path === "/v1/verify/completions") {
          json(res, await completions.record(await body(req)));
          return;
        }
        if (req.method === "POST" && path === "/v1/verify/datasets") {
          json(res, await datasets.receive(req));
          return;
        }
        const packet = path.match(/^\/v1\/verify\/reviews\/([a-f0-9]{64})$/);
        if (req.method === "GET" && packet)
          return jsonText(res, await reviews.packetText(packet[1]));
        throw new ProtocolError(
          "REVIEW_ONLY",
          "This Host delivers reviews only. Close it before starting the practice Host.",
          503,
        );
      } catch (error) {
        failure(res, error);
      }
    },
  );
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 7443, listen, resolve);
  });
  let discovery:
    Awaited<ReturnType<typeof startDiscoveryResponder>> | undefined;
  try {
    if (options.discoveryPort !== false) {
      const address = server.address();
      if (!address || typeof address === "string")
        throw Error("Host address unavailable");
      discovery = await startDiscoveryResponder(
        new X509Certificate(cert).fingerprint256
          .replaceAll(":", "")
          .toLowerCase(),
        address.port,
        options.discoveryPort,
      );
    }
  } catch (error) {
    await new Promise<void>((done) => server.close(() => done()));
    throw error;
  }
  server.once("close", () => discovery?.close());
  return server;
}
