import { it, expect } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createHash,
  randomBytes,
  randomUUID,
  X509Certificate,
} from "node:crypto";
import { execFileSync } from "node:child_process";
import { createReviewHost } from "./review-server";
import { ReviewInbox } from "./review-inbox";
import { remoteCall, type Pairing } from "./security";
import {
  verificationBundleSchema,
  annotate,
  unknownLabels,
} from "../shared/verification";
import {
  annotationDigest,
  batchStateSchema,
} from "../shared/verification-batch";
import { completedReviewZip } from "../shared/verification-zip";
import { createPlayerServer } from "./player-server";
it("review-only host reuses trust, delivers through a Player gateway and refuses every practice command", async () => {
  const root = mkdtempSync(join(tmpdir(), "101-review-only-"));
  const dir = join(root, "host");
  mkdirSync(dir);
  const certFile = join(dir, "host.pem"),
    keyFile = join(dir, "host-key.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-sha256",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      keyFile,
      "-out",
      certFile,
    ],
    { stdio: "ignore" },
  );
  const config = {
    hostId: randomUUID(),
    playerToken: randomBytes(32).toString("hex"),
    operatorToken: randomBytes(32).toString("hex"),
    certFile,
    keyFile,
  };
  writeFileSync(join(dir, "config.json"), JSON.stringify(config));
  // Production stale practice locks/journals must not be touched by review delivery.
  writeFileSync(join(dir, "live.lock"), "preserved stale lock");
  writeFileSync(join(dir, "live-journal.json"), "preserved journal");
  const before = new Map(
    readdirSync(dir).map((name) => [name, readFileSync(join(dir, name))]),
  );
  const fixture = verificationBundleSchema.parse(
    JSON.parse(readFileSync("tests/fixtures/verification.json", "utf8")),
  );
  const inbox = new ReviewInbox(join(root, "bot/verification/inbox"));
  const item = await inbox.enqueue(fixture);
  const server = await createReviewHost("127.0.0.1", {
    root,
    port: 0,
    discoveryPort: false,
  });
  const certificate = readFileSync(certFile, "utf8");
  const pair: Pairing = {
    version: 1,
    url: `https://127.0.0.1:${(server.address() as any).port}`,
    token: config.playerToken,
    certificate,
    fingerprint: new X509Certificate(certificate).fingerprint256
      .replaceAll(":", "")
      .toLowerCase(),
  };
  const playerDir = join(root, "player-profile");
  mkdirSync(join(playerDir, "player"), { recursive: true });
  writeFileSync(join(playerDir, "player/pairing.json"), JSON.stringify(pair));
  const gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir: playerDir,
  });
  try {
    expect(await remoteCall(pair, "/v1/status")).toMatchObject({
      reviewOnly: true,
      ready: false,
      available: false,
      league: {
        connected: false,
        capabilities: { observe: false, combatAI: false },
      },
    });
    for (const path of [
      "/v1/sessions",
      "/operator/availability",
      "/operator/recovery",
      "/v1/sessions/example/start",
    ])
      await expect(
        remoteCall({ ...pair, token: config.operatorToken }, path, "POST", {}),
      ).rejects.toMatchObject({ status: 503, code: "REVIEW_ONLY" });
    await expect(
      remoteCall({ ...pair, token: "0".repeat(64) }, "/v1/verify/inbox"),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      remoteCall({ ...pair, fingerprint: "0".repeat(64) }, "/v1/verify/inbox"),
    ).rejects.toThrow();
    const url = `http://127.0.0.1:${(gateway.server.address() as any).port}`;
    expect((await fetch(url + "/api/verify/inbox")).status).toBe(403);
    const headers = { "X-101-Client": "protocol-v1" };
    expect(
      await (await fetch(url + "/api/verify/inbox", { headers })).json(),
    ).toMatchObject({
      state: "connected",
      reviews: [{ reviewId: fixture.id }],
    });
    const text = await (
      await fetch(url + `/api/verify/reviews/${item.packetId}`, { headers })
    ).text();
    expect(JSON.parse(text)).toEqual(fixture);
    expect(text).not.toContain(config.playerToken);
    const completion = {
      schema: 1,
      completionId: randomUUID(),
      reviewId: fixture.id,
      packetId: item.packetId,
      packetSha256: item.sha256,
      reviewerId: randomUUID(),
      completedAt: "2026-10-04T22:00:00.000Z",
      frameCount: fixture.frames.length,
      annotationCount: fixture.frames.length,
      annotationsSha256: "a".repeat(64),
    };
    const logged = await fetch(url + "/api/verify/completions", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(completion),
    });
    expect(logged.status).toBe(200);
    const receipt = await logged.json();
    expect(receipt).toMatchObject({
      completionId: completion.completionId,
      reviewId: fixture.id,
      annotationsSha256: completion.annotationsSha256,
    });
    expect(
      await remoteCall(pair, "/v1/verify/completions", "POST", completion),
    ).toEqual(receipt);
    await expect(
      remoteCall(pair, "/v1/verify/completions", "POST", {
        ...completion,
        annotationsSha256: "b".repeat(64),
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      remoteCall(pair, "/v1/verify/completions", "POST", {
        ...completion,
        packetSha256: "b".repeat(64),
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      (
        await fetch(url + "/api/verify/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(completion),
        })
      ).status,
    ).toBe(403);
    const files = readdirSync(join(root, "bot/verification/completions"));
    expect(files).toHaveLength(1);
    const log = JSON.parse(
      readFileSync(
        join(root, "bot/verification/completions", files[0]),
        "utf8",
      ),
    );
    expect(log.request).toEqual(completion);
    expect(log.request).not.toHaveProperty("annotations");
    const receiptOnlyCatalog = await remoteCall<{
      reviews: Array<{ accepted?: unknown }>;
    }>(pair, "/v1/verify/inbox");
    expect(receiptOnlyCatalog.reviews[0].accepted).toBeUndefined();
    let answered = fixture;
    for (const frame of fixture.frames)
      answered = annotate(answered, frame.id, unknownLabels());
    const request = {
      ...completion,
      completionId: randomUUID(),
      reviewerId: randomUUID(),
      annotationsSha256: await annotationDigest(answered),
    };
    const state = batchStateSchema.parse({
      schema: 1,
      phase: "completed",
      origin: "reviewer",
      lockedAt: request.completedAt,
      packet: { packetId: item.packetId, sha256: item.sha256 },
      request,
    });
    const zip = Buffer.from(completedReviewZip(answered, state));
    const uploaded = await fetch(url + "/api/verify/datasets", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        schema: 1,
        zipSha256: createHash("sha256").update(zip).digest("hex"),
        zipBase64: zip.toString("base64"),
      }),
    });
    expect(uploaded.status).toBe(200);
    expect(
      await (await fetch(url + "/api/verify/inbox", { headers })).json(),
    ).toMatchObject({
      reviews: [
        {
          accepted: {
            packetId: item.packetId,
            packetSha256: item.sha256,
            completionId: request.completionId,
          },
        },
      ],
    });

    expect(await inbox.enqueue(fixture)).toEqual(item);
    for (const [name, bytes] of before)
      expect(readFileSync(join(dir, name))).toEqual(bytes);
    expect(readdirSync(dir).sort()).toEqual([...before.keys()].sort());
  } finally {
    await new Promise<void>((done) => gateway.server.close(() => done()));
    await new Promise<void>((done) => server.close(() => done()));
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);
it("review-only startup never provisions missing credentials", async () => {
  const root = mkdtempSync(join(tmpdir(), "101-missing-review-host-"));
  try {
    await expect(
      createReviewHost("127.0.0.1", { root, port: 0, discoveryPort: false }),
    ).rejects.toThrow();
    expect(readdirSync(root)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
