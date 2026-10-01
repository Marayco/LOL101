import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32, posix } from "node:path";
import { withinRoot } from "./http";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  hostUrl,
  localAddress,
  remoteCall,
  validatePairing,
  type Pairing,
} from "./security";
import type { Server } from "node:https";
let server: Server, pair: Pairing, root: string;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "101-host-test-"));
  process.env.ONE01_DATA_DIR = root;
  const { createHost } = await import("./server");
  const { makePairing } = await import("./config");
  const result = await createHost("demo", "127.0.0.1", 0);
  server = result.server;
  const port = (server.address() as { port: number }).port;
  pair = makePairing(`https://127.0.0.1:${port}`);
});
afterAll(async () => {
  if (server)
    await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
  delete process.env.ONE01_DATA_DIR;
});
it.each([
  "http://192.168.1.10:7443",
  "https://example.com",
  "https://8.8.8.8",
  "https://192.168.1.5/path",
  "https://user:password@127.0.0.1:7443",
  "https://127.0.0.1/?token=x",
])("rejects unsafe pairing target %s", (url) => {
  expect(() => hostUrl(url)).toThrow();
});
it("accepts only loopback or private LAN address literals", () => {
  expect(localAddress("10.0.0.2")).toBe(true);
  expect(localAddress("172.31.0.2")).toBe(true);
  expect(localAddress("172.32.0.2")).toBe(false);
  expect(localAddress("0.0.0.0")).toBe(false);
  expect(localAddress("private-host.example")).toBe(false);
});
it("requires valid bearer authentication even for status", async () => {
  await expect(
    remoteCall({ ...pair, token: "0".repeat(64) }, "/v1/status"),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED", status: 401 });
  const result: any = await remoteCall(pair, "/v1/status");
  expect(result).toMatchObject({ mode: "demo", role: "Bot Host", ready: true });
  expect(JSON.stringify(result)).not.toContain(pair.token);
});
it("rejects invalid certificate pins", async () => {
  expect(() =>
    validatePairing({ ...pair, fingerprint: "0".repeat(64) }),
  ).toThrow();
  await expect(
    remoteCall({ ...pair, fingerprint: "0".repeat(64) }, "/v1/status"),
  ).rejects.toThrow();
});
it("keeps operator controls and arbitrary League operations inaccessible to the Player", async () => {
  await expect(
    remoteCall(pair, "/operator/availability", "POST", { ready: false }),
  ).rejects.toMatchObject({ code: "OPERATOR_REQUIRED", status: 403 });
  await expect(
    remoteCall(pair, "/lol-lobby/v2/lobby", "POST", {}),
  ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
});
it("rejects malformed payloads before state changes", async () => {
  await expect(
    remoteCall(pair, "/v1/sessions", "POST", {
      requestId: "not-uuid",
      setup: {},
      credentials: "forbidden",
    }),
  ).rejects.toMatchObject({ status: 400 });
});
it("guards the loopback Player gateway against cross-origin and operator requests", async () => {
  const { createPlayerServer } = await import("./player-server");
  const gateway = await createPlayerServer("Player", 0);
  const port = (gateway.server.address() as { port: number }).port;
  try {
    const noHeader = await fetch(`http://127.0.0.1:${port}/api/connection`);
    expect(noHeader.status).toBe(403);
    const valid = await fetch(`http://127.0.0.1:${port}/api/connection`, {
      headers: { "X-101-Client": "protocol-v1" },
    });
    expect(valid.status).toBe(200);
    const foreign = await fetch(`http://127.0.0.1:${port}/api/connection`, {
      headers: {
        "X-101-Client": "protocol-v1",
        Origin: "https://evil.example",
      },
    });
    expect(foreign.status).toBe(403);
    const pairResponse = await fetch(`http://127.0.0.1:${port}/api/pair`, {
      method: "POST",
      headers: {
        "X-101-Client": "protocol-v1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        code:
          "101pair-" + Buffer.from(JSON.stringify(pair)).toString("base64url"),
      }),
    });
    expect(pairResponse.status).toBe(200);
    const operator = await fetch(
      `http://127.0.0.1:${port}/api/operator/availability`,
      {
        method: "POST",
        headers: {
          "X-101-Client": "protocol-v1",
          "Content-Type": "application/json",
        },
        body: '{"ready":false}',
      },
    );
    expect(operator.status).toBe(403);
  } finally {
    await new Promise<void>((resolve) => gateway.server.close(() => resolve()));
  }
});

it("serves nested Windows paths while rejecting sibling and parent directories on either platform", () => {
  expect(
    withinRoot("C:\\101\\dist", "C:\\101\\dist\\assets\\app.js", win32),
  ).toBe(true);
  expect(withinRoot("C:\\101\\dist", "C:\\101\\dist", win32)).toBe(true);
  expect(
    withinRoot("C:\\101\\dist", "C:\\101\\dist-secrets\\key.json", win32),
  ).toBe(false);
  expect(withinRoot("C:\\101\\dist", "D:\\private\\key.json", win32)).toBe(
    false,
  );
  expect(withinRoot("/101/dist", "/101/dist/assets/app.js", posix)).toBe(true);
  expect(withinRoot("/101/dist", "/101/.101/host/config.json", posix)).toBe(
    false,
  );
});

it("guards desktop restart against an active remote session and freezes new requests after approval", async () => {
  const { createPlayerServer } = await import("./player-server");
  const { randomUUID } = await import("node:crypto");
  const gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir: join(root, "desktop"),
  });
  const url = `http://127.0.0.1:${(gateway.server.address() as { port: number }).port}`;
  const post = (path: string, data: unknown) =>
    fetch(url + path, {
      method: "POST",
      headers: {
        "X-101-Client": "protocol-v1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(data),
    });
  try {
    const paired = await post("/api/pair", {
      code:
        "101pair-" + Buffer.from(JSON.stringify(pair)).toString("base64url"),
    });
    expect(paired.status).toBe(200);
    const response = await post("/api/v1/sessions", {
      requestId: randomUUID(),
      playerRiotId: "Desktop#101",
      setup: { lane: "Mid", player: "Ahri", opponent: "Vex", rank: "Silver" },
    });
    expect(response.status).toBe(200);
    const session = await response.json();
    expect(await gateway.canRestart()).toBe(false);
    const canceled = await post(`/api/v1/sessions/${session.id}/cancel`, {
      commandId: randomUUID(),
      revision: session.revision,
    });
    expect(canceled.status).toBe(200);
    expect(await gateway.canRestart()).toBe(true);
    expect((await post("/api/unpair", {})).status).toBe(409);
  } finally {
    await new Promise<void>((resolve) => gateway.server.close(() => resolve()));
  }
});

it("rejects a second host process for the same journal and refuses to unlock a running host", async () => {
  const { createHost } = await import("./server");
  const { unlockStoppedHost } = await import("./lock");
  await expect(createHost("demo", "127.0.0.1", 0)).rejects.toThrow(
    "owns this journal",
  );
  expect(() => unlockStoppedHost("demo")).toThrow("still running");
});

it("reports Player connection transitions and request failures without credentials, player IDs or full URLs", async () => {
  const { createPlayerServer } = await import("./player-server");
  const events: unknown[] = [];
  const gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir: join(root, "diagnostics"),
    onDiagnostic: (event) => {
      events.push(event);
    },
  });
  const url = `http://127.0.0.1:${(gateway.server.address() as { port: number }).port}`;
  const headers = {
    "X-101-Client": "protocol-v1",
    "Content-Type": "application/json",
  };
  try {
    const code =
      "101pair-" + Buffer.from(JSON.stringify(pair)).toString("base64url");
    expect(
      (
        await fetch(url + "/api/pair", {
          method: "POST",
          headers,
          body: JSON.stringify({ code }),
        })
      ).status,
    ).toBe(200);
    for (let i = 0; i < 3; i++)
      await fetch(url + "/api/connection", { headers });
    expect(
      events.filter((e: any) => e.event === "host_connected"),
    ).toHaveLength(1);
    expect(
      (
        await fetch(url + "/api/v1/sessions", {
          method: "POST",
          headers,
          body: JSON.stringify({
            playerRiotId: "SecretPlayer#123",
            password: "private",
          }),
        })
      ).status,
    ).toBe(400);
    expect(events).toContainEqual({
      event: "request_failed",
      operation: "request",
      code: "INVALID_REQUEST",
      frames: [],
    });
    for (const secret of [
      pair.url,
      pair.token,
      pair.certificate,
      code,
      "SecretPlayer#123",
      "private",
    ])
      expect(JSON.stringify(events)).not.toContain(secret);
  } finally {
    await new Promise<void>((resolve) => gateway.server.close(() => resolve()));
  }
});
