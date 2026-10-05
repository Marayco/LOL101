/** Temporary, review-only LAN capability. No Host credentials or game adapter. */
import https from "node:https";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, rename, open, lstat } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { ReviewInbox } from "./review-inbox";
import { ReviewCompletionLog } from "./review-completions";
import { CompletedDatasets } from "./completed-datasets";
import { localAddress, safeEqual } from "./security";
import {
  annotate,
  latestAnnotation,
  unknownLabels,
  regionAnswerSchema,
  verificationBundleSchema,
  type VerificationBundle,
} from "../shared/verification";
import {
  annotationDigest,
  batchStateSchema,
  type BatchState,
} from "../shared/verification-batch";
import { completedReviewZip } from "../shared/verification-zip";
import { phoneReviewHtml } from "./phone-review-ui";

const sha = (v: string | Uint8Array) =>
  createHash("sha256").update(v).digest("hex");
const answerSchema = z
  .object({
    frameId: z.string(),
    regionId: z.string(),
    classification: regionAnswerSchema.shape.classification,
    operationId: z.string().uuid(),
    version: z.number().int().nonnegative(),
  })
  .strict();
const journalSchema = z.object({
  schema: z.literal(1),
  packetSha256: z.string(),
  reviewerId: z.string().uuid(),
  bundle: verificationBundleSchema,
  version: z.number().int().nonnegative(),
  operations: z
    .array(z.object({ id: z.string().uuid(), digest: z.string() }))
    .max(64),
  completion: batchStateSchema.optional(),
  accepted: z.boolean(),
});

export async function createPhoneReview(options: {
  root: string;
  reviewId: string;
  listen: string;
  port?: number;
  cert: Buffer;
  key: Buffer;
  ttlMs?: number;
  now?: () => number;
}) {
  if (!localAddress(options.listen) || options.listen === "localhost")
    throw Error("Literal private LAN address required");
  const now = options.now ?? Date.now,
    ttl = options.ttlMs ?? 60 * 60 * 1000;
  if (ttl <= 0 || ttl > 60 * 60 * 1000)
    throw Error("At most one hour of review access");
  const expiresAt = now() + ttl;
  const inbox = new ReviewInbox(join(options.root, "bot/verification/inbox"));
  const packet = (await inbox.list()).find(
    (p) => p.reviewId === options.reviewId,
  );
  if (!packet) throw Error("Selected review is unavailable");
  const original = await inbox.packet(packet.packetId);
  const count = original.frames.reduce(
    (n, f) => n + (f.regionReview?.regions.length ?? 0),
    0,
  );
  if (count < 1 || count > 4 || original.frames.some((f) => !f.regionReview))
    throw Error("Grant is limited to four regional questions");
  const dir = join(options.root, "phone-review", packet.packetId),
    file = join(dir, "draft.json");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if ((await lstat(dir)).isSymbolicLink())
    throw Error("Private draft directory required");
  let journal: z.infer<typeof journalSchema>;
  try {
    const f = await open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const s = await f.stat();
      if (!s.isFile() || s.size > 25_000_000) throw Error("Draft too large");
      journal = journalSchema.parse(JSON.parse(await f.readFile("utf8")));
    } finally {
      await f.close();
    }
    if (
      journal.packetSha256 !== packet.sha256 ||
      journal.bundle.id !== original.id ||
      JSON.stringify(journal.bundle.frames) !==
        JSON.stringify(original.frames) ||
      journal.bundle.sourceCommit !== original.sourceCommit
    )
      throw Error("Draft original media changed");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    journal = {
      schema: 1,
      packetSha256: packet.sha256,
      reviewerId: randomUUID(),
      bundle: original,
      version: 0,
      operations: [],
      accepted: false,
    };
  }
  async function persist(next: typeof journal) {
    const temp = join(dir, randomUUID() + ".tmp"),
      f = await open(temp, "wx", 0o600);
    try {
      await f.writeFile(JSON.stringify(next));
      await f.sync();
    } finally {
      await f.close();
    }
    await rename(temp, file);
    journal = next;
  }
  const completions = new ReviewCompletionLog(
    join(options.root, "bot/verification/completions"),
    inbox,
  );
  const datasets = new CompletedDatasets(
    join(options.root, "bot/verification/completed-datasets"),
    inbox,
    completions,
  );
  let serial = Promise.resolve<unknown>(undefined);
  function exclusive<T>(fn: () => Promise<T>) {
    const work = serial.then(fn);
    serial = work.catch(() => {});
    return work;
  }
  function state() {
    return {
      reviewId: original.id,
      version: journal.version,
      expiresAt: new Date(expiresAt).toISOString(),
      completed: journal.accepted,
      locked: !!journal.completion,
      frames: original.frames.map((f, i) => ({
        id: f.id,
        image: "/image/" + i,
        regions: f.regionReview!.regions,
        answers:
          latestAnnotation(journal.bundle, f.id)?.labels.regionAnswers ?? [],
      })),
    };
  }
  const bootstrap = randomBytes(24).toString("base64url"),
    bootstrapHash = sha(bootstrap);
  let unused = true,
    sessionHash = "",
    revoked = false,
    total = 0;
  const limits = new Map<string, { at: number; n: number }>();
  const script = phoneReviewHtml.match(/<script>([\s\S]*?)<\/script>/)![1];
  const scriptHash = createHash("sha256").update(script).digest("base64");
  const server = https.createServer(
    {
      cert: options.cert,
      key: options.key,
      minVersion: "TLSv1.2",
      requestTimeout: 5000,
      headersTimeout: 5000,
    },
    async (req, res) => {
      const send = (status: number, value: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(value));
      };
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader(
        "Content-Security-Policy",
        `default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      );
      try {
        const addr = req.socket.remoteAddress?.replace(/^::ffff:/, "") ?? "";
        if (
          !localAddress(addr) ||
          req.headers.host !==
            `${options.listen}:${(server.address() as import("node:net").AddressInfo).port}`
        )
          return send(403, { error: "Local network only" });
        if (revoked || now() >= expiresAt)
          return send(410, { error: "This temporary review link has expired" });
        if (req.url?.includes("?") || !req.url)
          return send(404, { error: "Unavailable" });
        let budget = limits.get(addr);
        if (!budget || now() - budget.at >= 60_000) {
          if (limits.size >= 64 && !limits.has(addr))
            return send(429, { error: "Rate limit" });
          budget = { at: now(), n: 0 };
          limits.set(addr, budget);
        }
        if (++budget.n > 120 || ++total > 10000)
          return send(429, { error: "Rate limit" });
        if (req.method === "GET" && req.url === "/") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          return res.end(phoneReviewHtml);
        }
        if (
          req.method === "POST" &&
          (req.headers.origin !== `https://${req.headers.host}` ||
            req.headers["x-101-review"] !== "phone-v1")
        )
          return send(403, { error: "Review page required" });
        const body = async () => {
          let text = "";
          for await (const chunk of req) {
            text += chunk;
            if (Buffer.byteLength(text) > 4096)
              throw Error("Request too large");
          }
          return JSON.parse(text);
        };
        if (req.method === "POST" && req.url === "/bootstrap") {
          const input = z
            .object({ code: z.string().max(64) })
            .strict()
            .parse(await body());
          if (!unused || !safeEqual(sha(input.code), bootstrapHash))
            return send(401, { error: "Invalid or already used review link" });
          unused = false;
          const token = randomBytes(32).toString("base64url");
          sessionHash = sha(token);
          res.setHeader(
            "Set-Cookie",
            `__Host-review=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${Math.floor((expiresAt - now()) / 1000)}`,
          );
          return send(200, state());
        }
        const cookie = req.headers.cookie?.match(
          /(?:^|;\s*)__Host-review=([A-Za-z0-9_-]{43})(?:;|$)/,
        )?.[1];
        if (!cookie || !sessionHash || !safeEqual(sha(cookie), sessionHash))
          return send(401, { error: "Open your temporary review link" });
        if (req.method === "GET" && req.url === "/state")
          return send(200, state());
        const image = req.url.match(/^\/image\/([0-2])$/);
        if (req.method === "GET" && image) {
          const f = original.frames[Number(image[1])];
          if (!f) return send(404, { error: "Unavailable" });
          const bytes = Buffer.from(f.image.split(",")[1], "base64");
          res.writeHead(200, {
            "Content-Type": f.image.startsWith("data:image/png")
              ? "image/png"
              : "image/jpeg",
          });
          return res.end(bytes);
        }
        if (req.method === "POST" && req.url === "/answer") {
          const input = answerSchema.parse(await body());
          return send(
            200,
            await exclusive(async () => {
              const digest = sha(JSON.stringify(input)),
                prior = journal.operations.find(
                  (o) => o.id === input.operationId,
                );
              if (prior) {
                if (prior.digest !== digest)
                  throw Error("Operation identity changed");
                return state();
              }
              if (
                journal.completion ||
                input.version !== journal.version ||
                journal.operations.length >= 64
              )
                throw Error("Refresh before editing");
              const frame = original.frames.find((f) => f.id === input.frameId);
              if (
                !frame?.regionReview?.regions.some(
                  (r) => r.id === input.regionId,
                )
              )
                throw Error("Outside selected questions");
              const labels =
                latestAnnotation(journal.bundle, frame.id)?.labels ??
                unknownLabels();
              const next = annotate(
                journal.bundle,
                frame.id,
                {
                  ...labels,
                  regionAnswers: [
                    ...(labels.regionAnswers ?? []).filter(
                      (r) => r.regionId !== input.regionId,
                    ),
                    {
                      regionId: input.regionId,
                      classification: input.classification,
                    },
                  ],
                },
                new Date(now()).toISOString(),
                {
                  reviewerId: journal.reviewerId,
                  reviewedMedia: "frame_only",
                  answeredFields: ["regionAnswers." + input.regionId],
                },
              );
              await persist({
                ...journal,
                bundle: next,
                version: journal.version + 1,
                operations: [
                  ...journal.operations,
                  { id: input.operationId, digest },
                ],
              });
              return state();
            }),
          );
        }
        if (req.method === "POST" && req.url === "/complete") {
          z.object({})
            .strict()
            .parse(await body());
          return send(
            200,
            await exclusive(async () => {
              if (journal.accepted) return state();
              if (!journal.completion) {
                if (
                  original.frames.some((f) =>
                    f.regionReview!.regions.some(
                      (r) =>
                        !latestAnnotation(
                          journal.bundle,
                          f.id,
                        )?.labels.regionAnswers?.some(
                          (a) => a.regionId === r.id,
                        ),
                    ),
                  )
                )
                  throw Error("Answer or skip every box first");
                const time = new Date(now()).toISOString();
                const completion: BatchState = {
                  schema: 1,
                  phase: "completed",
                  origin: "reviewer",
                  lockedAt: time,
                  packet: { packetId: packet.packetId, sha256: packet.sha256 },
                  request: {
                    schema: 1,
                    completionId: randomUUID(),
                    reviewId: original.id,
                    packetId: packet.packetId,
                    packetSha256: packet.sha256,
                    reviewerId: journal.reviewerId,
                    completedAt: time,
                    frameCount: original.frames.length,
                    annotationCount: journal.bundle.annotations.length,
                    annotationsSha256: await annotationDigest(journal.bundle),
                  },
                };
                await persist({ ...journal, completion });
              }
              const bytes = Buffer.from(
                completedReviewZip(journal.bundle, journal.completion!),
              );
              await datasets.accept({
                schema: 1,
                zipSha256: sha(bytes),
                zipBase64: bytes.toString("base64"),
              });
              await persist({ ...journal, accepted: true });
              return state();
            }),
          );
        }
        return send(404, { error: "Unavailable" });
      } catch {
        return send(409, {
          error:
            "Could not save. Refresh and retry; saved answers are retained.",
        });
      }
    },
  );
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 7444, options.listen, resolve);
  });
  const port = (server.address() as import("node:net").AddressInfo).port;
  const timer = setTimeout(() => {
    revoked = true;
    sessionHash = "";
    server.close();
    server.closeAllConnections();
  }, ttl);
  timer.unref();
  const close = async () => {
    revoked = true;
    sessionHash = "";
    clearTimeout(timer);
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  };
  return {
    server,
    link: `https://${options.listen}:${port}/#${bootstrap}`,
    expiresAt,
    close,
  };
}
