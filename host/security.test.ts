import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32, posix } from "node:path";
import { withinRoot } from "./http";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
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
  const result = await createHost("127.0.0.1", 0);
  server = result.server;
  const port = (server.address() as { port: number }).port;
  pair = makePairing(`https://127.0.0.1:${port}`);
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
it("keeps operator controls and unknown routes inaccessible to the Player", async () => {
  await expect(
    remoteCall(pair, "/operator/availability", "POST", { ready: false }),
  ).rejects.toMatchObject({ code: "OPERATOR_REQUIRED", status: 403 });
  await expect(
    remoteCall(pair, "/v1/anything-else", "POST", {}),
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
    const unknown = await fetch(`http://127.0.0.1:${port}/api/v1/unknown`, {
      method: "POST",
      headers: { "X-101-Client": "protocol-v1" },
    });
    expect(unknown.status).toBe(404);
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
it("rejects a second host process for the same journal and refuses to unlock a running host", async () => {
  const { createHost } = await import("./server");
  const { unlockStoppedHost } = await import("./lock");
  await expect(createHost("127.0.0.1", 0)).rejects.toThrow("owns this journal");
  expect(() => unlockStoppedHost()).toThrow("still running");
});
it("remembers first pairing and reconnects to the same pinned host at a new address without approval", async () => {
  const { createPlayerServer } = await import("./player-server");
  const { writePrivate } = await import("./config");
  const dataDir = join(root, "rediscovery");
  const file = join(dataDir, "player/pairing.json");
  writePrivate(file, { ...pair, url: "https://127.0.0.1:1" });
  const discover = vi.fn(async () => [pair.url]);
  let gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir,
    discover,
  });
  const get = () =>
    fetch(
      `http://127.0.0.1:${(gateway.server.address() as { port: number }).port}/api/connection`,
      { headers: { "X-101-Client": "protocol-v1" } },
    );
  try {
    expect((await (await get()).json()).paired).toBe(true);
    await vi.waitFor(() =>
      expect(JSON.parse(readFileSync(file, "utf8")).url).toBe(pair.url),
    );
    expect((await (await get()).json()).reachable).toBe(true);
    expect(discover).toHaveBeenCalledTimes(1);
    await new Promise<void>((done) => gateway.server.close(() => done()));
    gateway = await createPlayerServer("Player", 0, false, undefined, {
      dataDir,
      discover,
    });
    expect((await (await get()).json()).reachable).toBe(true);
    expect(discover).toHaveBeenCalledTimes(1);
  } finally {
    await new Promise<void>((done) => gateway.server.close(() => done()));
  }
});
it("cannot restore trust after Unpair while discovery is in flight", async () => {
  const { createPlayerServer } = await import("./player-server");
  const { writePrivate } = await import("./config");
  const dataDir = join(root, "unpair-discovery");
  const file = join(dataDir, "player/pairing.json");
  writePrivate(file, { ...pair, url: "https://127.0.0.1:1" });
  let finish!: (addresses: string[]) => void;
  const discover = vi.fn(
    () =>
      new Promise<string[]>((done) => {
        finish = done;
      }),
  );
  const gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir,
    discover,
  });
  const url = `http://127.0.0.1:${(gateway.server.address() as { port: number }).port}`;
  const headers = { "X-101-Client": "protocol-v1" };
  try {
    await fetch(url + "/api/connection", { headers });
    expect(discover).toHaveBeenCalledTimes(1);
    expect(
      (await fetch(url + "/api/unpair", { method: "POST", headers })).status,
    ).toBe(200);
    finish([pair.url]);
    await new Promise((done) => setTimeout(done, 50));
    expect(JSON.parse(readFileSync(file, "utf8"))).toBeNull();
    expect(
      (await (await fetch(url + "/api/connection", { headers })).json()).paired,
    ).toBe(false);
  } finally {
    await new Promise<void>((done) => gateway.server.close(() => done()));
  }
});
it("exposes a scoped first-pairing code only in the local Bot Host role", async () => {
  const { createPlayerServer } = await import("./player-server");
  const { setupHost } = await import("./config");
  const operator = await createPlayerServer("Bot Host", 0, false, pair.url);
  const player = await createPlayerServer("Player", 0, false, undefined, {
    dataDir: join(root, "no-code-player"),
  });
  const get = (
    gateway: typeof operator,
    headers = { "X-101-Client": "protocol-v1" },
  ) =>
    fetch(
      `http://127.0.0.1:${(gateway.server.address() as { port: number }).port}/api/pairing-code`,
      { headers },
    );
  try {
    expect((await get(player)).status).toBe(403);
    expect((await get(operator, { "X-101-Client": "" })).status).toBe(403);
    const value = await (await get(operator)).json();
    const trusted = validatePairing(
      JSON.parse(Buffer.from(value.code.slice(8), "base64url").toString()),
    );
    expect(trusted.token).toBe(pair.token);
    expect(trusted.token).not.toBe(setupHost().operatorToken);
    expect(await remoteCall(trusted, "/v1/status")).toMatchObject({
      role: "Bot Host",
    });
  } finally {
    await Promise.all(
      [operator, player].map(
        (g) => new Promise<void>((done) => g.server.close(() => done())),
      ),
    );
  }
});
