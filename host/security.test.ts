import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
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
import type { DiagnosticEvent } from "../shared/diagnostics";
import { ProtocolError } from "../shared/protocol";
import type { HostEngine } from "./engine";
import { nativeStatusPackets } from "./bot/fixtures/status-packets";
import { execFileSync } from "node:child_process";
import { botProgressSchema } from "../shared/bot-progress";
let server: Server, pair: Pairing, root: string;
let hostEngine: HostEngine;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "101-host-test-"));
  process.env.ONE01_DATA_DIR = root;
  const { createHost } = await import("./server");
  const { makePairing } = await import("./config");
  const result = await createHost("demo", "127.0.0.1", 0);
  server = result.server;
  hostEngine = result.engine;
  const port = (server.address() as { port: number }).port;
  pair = makePairing(`https://127.0.0.1:${port}`);
});
it("delivers Python status variants over pinned HTTPS through both Mac and paired Windows gateways", async () => {
  const { createPlayerServer } = await import("./player-server");
  const playerDir = join(root, "status-player");
  mkdirSync(join(playerDir, "player"), { recursive: true });
  writeFileSync(join(playerDir, "player/pairing.json"), JSON.stringify(pair));
  const diagnostics: DiagnosticEvent[] = [];
  const operator = await createPlayerServer("Bot Host", 0, false, pair.url, {
    dataDir: join(root, "status-operator"),
  });
  const player = await createPlayerServer("Player", 0, false, undefined, {
    dataDir: playerDir,
    onDiagnostic: (e) => diagnostics.push(e),
  });
  // The preceding controller/engine suite verifies ingestion. Inject only the
  // observation here: use the real authenticated host route and both gateways.
  const original = hostEngine.status.bind(hostEngine);
  const packets = nativeStatusPackets();
  let gameplay = packets[0];
  const status = vi.spyOn(hostEngine, "status").mockImplementation((touch) => {
    const value = original(touch);
    return { ...value, league: { ...value.league, gameplay } };
  });
  try {
    const all = [
      ...packets,
      {
        phase: "paused" as const,
        detail: "Mac Vex status packet rejected; controls paused",
        errorCode: "BOT_STATUS" as const,
      },
    ];
    for (const packet of all) {
      gameplay = packet;
      for (const gateway of [operator, player]) {
        const response = await fetch(
          `http://127.0.0.1:${(gateway.server.address() as { port: number }).port}/api/connection`,
          { headers: { "X-101-Client": "protocol-v1" } },
        );
        expect(response.ok).toBe(true);
        const connection = await response.json();
        expect(connection.reachable).toBe(true);
        expect(connection.host.league.gameplay).toEqual(packet);
        expect(JSON.stringify(connection)).not.toContain(pair.token);
      }
    }
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        event: "bot_state",
        botPhase: "paused",
        code: "BOT_STATUS",
      }),
    );
  } finally {
    status.mockRestore();
    await Promise.all(
      [operator, player].map(
        (g) => new Promise<void>((r) => g.server.close(() => r())),
      ),
    );
  }
}, 20000);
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
it("keeps Vex history on the Mac operator loopback and validates its contents", async () => {
  const { createPlayerServer } = await import("./player-server");
  const dataDir=join(root,"progress");mkdirSync(join(dataDir,"bot"),{recursive:true});
  const file=join(dataDir,"bot/progress.json");
  writeFileSync(file,JSON.stringify({version:1,matches:[]}));
  const operator=await createPlayerServer("Bot Host",0,false,pair.url,{dataDir});
  const player=await createPlayerServer("Player",0,false,undefined,{dataDir:join(root,"progress-player")});
  const url=(g:typeof operator)=>`http://127.0.0.1:${(g.server.address() as any).port}/api/bot/progress`;
  const headers={"X-101-Client":"protocol-v1"};
  try {
    expect((await fetch(url(player),{headers})).status).toBe(403);
    expect((await fetch(url(operator))).status).toBe(403);
    expect((await fetch(url(operator),{headers:{...headers,Origin:"https://foreign.example"}})).status).toBe(403);
    const valid=await fetch(url(operator),{headers});expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual({version:1,matches:[]});
    writeFileSync(file,JSON.stringify({version:1,matches:[],password:"secret"}));
    const invalid=await fetch(url(operator),{headers});expect(invalid.ok).toBe(false);
    expect(await invalid.text()).not.toContain("secret");
  } finally {
    await Promise.all([operator,player].map(g=>new Promise<void>(r=>g.server.close(()=>r()))));
  }
});
it("serializes actual Python progress through the operator gateway without inventing scores or exporting local readback", async () => {
  const { createPlayerServer } = await import("./player-server");
  const dataDir = join(root, "python-progress");
  mkdirSync(join(dataDir, "bot"), { recursive: true });
  const file = join(dataDir, "bot/progress.json");
  const histories = JSON.parse(execFileSync(
    process.env.ONE01_BOT_PYTHON ?? (process.platform === "win32" ? "python" : "python3"),
    ["-c", `import sys,json,tempfile
sys.path.insert(0,'host/bot')
from progress import Progress
from scores import observation
snapshots=[]
with tempfile.TemporaryDirectory() as d:
 p=Progress(d);p.begin({'gameId':101},'Garen',True)
 def keep(stage): snapshots.append({'stage':stage,'history':json.loads(p.file.read_text())})
 keep('started')
 w={'game_time':30,'health':1,'gold':0,'cs':None,'kills':None,'deaths':0,'assists':0,
    'score_readback':observation({'creepScore':0,'kills':None,'deaths':0,'assists':0},30,1,1.01,0)}
 p.sample(w);keep('unknown')
 w.update(game_time=60,cs=5,kills=0,score_readback=observation({'creepScore':5,'kills':0,'deaths':0,'assists':0},60,2,2.01,0))
 p.sample(w);keep('known')
 p.finish();keep('interrupted')
 p.end_stats({'gameId':101,'gameLength':600,'localPlayer':{'championId':711,'isLocalPlayer':True,'stats':{
   'CHAMPIONS_KILLED':2,'NUM_DEATHS':1,'ASSISTS':0,'MINIONS_KILLED':42,'TOTAL_DAMAGE_DEALT_TO_CHAMPIONS':2000,'GOLD_EARNED':3000,'WIN':1}}})
 keep('completed')
 p=Progress(d+'/legacy');p.begin({'gameId':102},'Garen',True)
 p.sample({'game_time':30,'health':1,'gold':0,'cs':0,'kills':0,'deaths':0,'assists':0});keep('legacy')
print(json.dumps(snapshots))`],
    { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } },
  ));
  const operator = await createPlayerServer("Bot Host", 0, false, pair.url, { dataDir });
  const player = await createPlayerServer("Player", 0, false, undefined, { dataDir });
  const url = (g: typeof operator) => `http://127.0.0.1:${(g.server.address() as any).port}/api/bot/progress`;
  const headers = { "X-101-Client": "protocol-v1" };
  try {
    expect((await fetch(url(player), { headers })).status).toBe(403);
    for (const { stage, history } of histories) {
      const bytes = JSON.stringify(history);
      writeFileSync(file, bytes);
      const response = await fetch(url(operator), { headers });
      expect(response.status, stage).toBe(200);
      const summary = botProgressSchema.parse(await response.json());
      expect(summary.matches[0].cs, stage).toBe(history.matches[0].cs);
      expect(summary.matches[0].kills, stage).toBe(history.matches[0].kills);
      expect(summary.matches[0].status, stage).toBe(history.matches[0].status);
      expect(JSON.stringify(summary)).not.toContain("scoreReadback");
      expect(readFileSync(file, "utf8")).toBe(bytes);
      if (stage === "started") {
        expect(summary.matches[0]).toMatchObject({ kills: null, deaths: null, assists: null, cs: null, samples: [] });
      } else if (stage === "unknown") {
        expect(summary.matches[0].samples[0]).toMatchObject({ kills: null, deaths: 0, cs: null });
        expect(history.matches[0].samples[0].scoreReadback.mappedOwnScores.cs).toBe(0);
      } else if (stage === "completed") {
        expect(summary.matches[0]).toMatchObject({ cs: 42, kills: 2, deaths: 1, assists: 0, damageToChampions: 2000, goldEarned: 3000, result: "win" });
      } else if (stage === "legacy") {
        expect(summary.matches[0].samples[0]).toMatchObject({ kills: 0, deaths: 0, cs: 0 });
      }
    }
    const history = histories.find((v: any) => v.stage === "unknown").history;
    // A diagnostic field is local-only even if it acquires private data later.
    history.matches[0].samples[0].scoreReadback.riotId = "NeverExport#101";
    writeFileSync(file, JSON.stringify(history));
    const privateReadback = await fetch(url(operator), { headers });
    expect(privateReadback.status).toBe(200);
    expect(await privateReadback.text()).not.toContain("NeverExport");
    history.matches[0].samples[0].password = "UnexpectedFieldMustFail";
    writeFileSync(file, JSON.stringify(history));
    const rejected = await fetch(url(operator), { headers });
    expect(rejected.ok).toBe(false);
    expect(await rejected.text()).not.toContain("UnexpectedFieldMustFail");
  } finally {
    await Promise.all([operator, player].map(g => new Promise<void>(r => g.server.close(() => r()))));
  }
}, 20000);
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
      setup: { lane: "Mid", player: "Ahri", opponent: "Vex", rank: "Iron" },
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

it("automatically enrolls from authenticated private trust, deduplicates polls and persists without a pairing click", async () => {
  const { createPlayerServer } = await import("./player-server");
  const { privateHostLink, hostLinkTag, hostLinkRepository } =
    await import("./enrollment");
  const token = "github_pat_test_private_access";
  const request = vi.fn(
    async (url: string | URL | Request, options?: RequestInit) => {
      expect(options?.headers).toMatchObject({
        Authorization: `Bearer ${token}`,
      });
      expect(options?.redirect).toBe("error");
      const value = String(url).endsWith(`/releases/tags/${hostLinkTag}`)
        ? {
            tag_name: hostLinkTag,
            prerelease: true,
            draft: false,
            body: JSON.stringify(pair),
          }
        : { private: true, full_name: hostLinkRepository };
      return new Response(JSON.stringify(value));
    },
  );
  const dataDir = join(root, "auto-enroll");
  const autoPair = vi.fn(async () =>
    privateHostLink(token, request as typeof fetch),
  );
  let gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir,
    autoPair,
  });
  const get = async () =>
    (
      await fetch(
        `http://127.0.0.1:${(gateway.server.address() as { port: number }).port}/api/connection`,
        { headers: { "X-101-Client": "protocol-v1" } },
      )
    ).json();
  try {
    await Promise.all([get(), get(), get()]);
    await vi.waitFor(async () =>
      expect(await get()).toMatchObject({ paired: true, reachable: true }),
    );
    expect(autoPair).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(await get())).not.toContain(pair.token);
    await new Promise<void>((done) => gateway.server.close(() => done()));
    gateway = await createPlayerServer("Player", 0, false, undefined, {
      dataDir,
      autoPair,
    });
    expect(await get()).toMatchObject({ paired: true, reachable: true });
    expect(autoPair).toHaveBeenCalledTimes(1);
  } finally {
    await new Promise<void>((done) => gateway.server.close(() => done()));
  }
});

it("never adopts public, unauthorized, malformed or unpinned host trust", async () => {
  const { privateHostLink, hostLinkTag, hostLinkRepository } =
    await import("./enrollment");
  for (const bad of [
    "public",
    "unauthorized",
    "pin",
    "operator-extra",
    "public-url",
    "not-prerelease",
  ]) {
    const request = vi.fn(async (url: string | URL | Request) => {
      if (bad === "unauthorized")
        return new Response("Unauthorized", { status: 401 });
      if (!String(url).endsWith(`/releases/tags/${hostLinkTag}`))
        return new Response(
          JSON.stringify({
            private: bad !== "public",
            full_name: hostLinkRepository,
          }),
        );
      const candidate =
        bad === "pin"
          ? { ...pair, fingerprint: "0".repeat(64) }
          : bad === "operator-extra"
            ? { ...pair, operatorToken: "0".repeat(64) }
            : bad === "public-url"
              ? { ...pair, url: "https://example.com" }
              : pair;
      return new Response(
        JSON.stringify({
          tag_name: hostLinkTag,
          draft: false,
          prerelease: bad !== "not-prerelease",
          body: JSON.stringify(candidate),
        }),
      );
    });
    await expect(
      privateHostLink("private-token", request as typeof fetch),
    ).rejects.toThrow();
  }
  const request = vi.fn();
  expect(await privateHostLink(undefined, request)).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
});

it("Unpair cancels pending automatic enrollment and stays opted out after restart", async () => {
  const { createPlayerServer } = await import("./player-server");
  let finish!: (value: Pairing) => void;
  const autoPair = vi.fn(
    () =>
      new Promise<Pairing>((done) => {
        finish = done;
      }),
  );
  const dataDir = join(root, "auto-unpair");
  let gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir,
    autoPair,
  });
  const url = () =>
    `http://127.0.0.1:${(gateway.server.address() as { port: number }).port}`;
  const headers = { "X-101-Client": "protocol-v1" };
  try {
    await fetch(url() + "/api/connection", { headers });
    expect(autoPair).toHaveBeenCalledTimes(1);
    await fetch(url() + "/api/unpair", { method: "POST", headers });
    finish(pair);
    await new Promise((done) => setTimeout(done, 50));
    expect(
      JSON.parse(readFileSync(join(dataDir, "player/pairing.json"), "utf8")),
    ).toBeNull();
    await new Promise<void>((done) => gateway.server.close(() => done()));
    gateway = await createPlayerServer("Player", 0, false, undefined, {
      dataDir,
      autoPair,
    });
    expect(
      await (await fetch(url() + "/api/connection", { headers })).json(),
    ).toMatchObject({ paired: false, automaticPairing: false });
    expect(autoPair).toHaveBeenCalledTimes(1);
  } finally {
    await new Promise<void>((done) => gateway.server.close(() => done()));
  }
});

it("does not save automatic trust when the host credential fails and retries after restart", async () => {
  const { createPlayerServer } = await import("./player-server");
  const { existsSync } = await import("node:fs");
  const dataDir = join(root, "auto-auth-failure");
  const discover = vi.fn(async () => []);
  let candidate = { ...pair, token: "0".repeat(64) };
  const autoPair = vi.fn(async () => candidate);
  let gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir,
    autoPair,
    discover,
  });
  const get = async () =>
    (
      await fetch(
        `http://127.0.0.1:${(gateway.server.address() as { port: number }).port}/api/connection`,
        { headers: { "X-101-Client": "protocol-v1" } },
      )
    ).json();
  try {
    await get();
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    expect(existsSync(join(dataDir, "player/pairing.json"))).toBe(false);
    expect(await get()).toMatchObject({ paired: false, reachable: false });
    await new Promise<void>((done) => gateway.server.close(() => done()));
    candidate = pair;
    gateway = await createPlayerServer("Player", 0, false, undefined, {
      dataDir,
      autoPair,
      discover,
    });
    await get();
    await vi.waitFor(async () =>
      expect(await get()).toMatchObject({ paired: true, reachable: true }),
    );
  } finally {
    await new Promise<void>((done) => gateway.server.close(() => done()));
  }
});

it("serializes local joins, rejects renderer targets and keeps cancellation available while League opens", async () => {
  const security = await import("./security");
  const { createPlayerServer } = await import("./player-server");
  const id = crypto.randomUUID();
  const host: any = {
    mode: "live",
    session: { id, phase: "waiting_for_player" },
  };
  const original = security.remoteCall;
  const remote = vi
    .spyOn(security, "remoteCall")
    .mockImplementation(async (_pair, path) => {
      if (path === "/v1/status") {
        await new Promise((r) => setTimeout(r, 10));
        return host;
      }
      if (path.endsWith("/cancel")) {
        host.session.phase = "canceled";
        return host.session;
      }
      return original(_pair, path);
    });
  let complete!: () => void;
  let assertCurrent!: () => Promise<any>;
  const joinLeague = vi.fn(async (_host, current) => {
    assertCurrent = current;
    await new Promise<void>((resolve) => {
      complete = resolve;
    });
  });
  const gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir: join(root, "join"),
    playerLeague: { join: joinLeague },
  });
  const url = `http://127.0.0.1:${(gateway.server.address() as { port: number }).port}`;
  const headers = {
    "X-101-Client": "protocol-v1",
    "Content-Type": "application/json",
  };
  const post = (path: string, value: unknown) =>
    fetch(url + path, { method: "POST", headers, body: JSON.stringify(value) });
  try {
    expect(
      (await post("/api/player/join-lobby", { sessionId: id })).status,
    ).toBe(409);
    await post("/api/pair", {
      code:
        "101pair-" + Buffer.from(JSON.stringify(pair)).toString("base64url"),
    });
    expect(
      (
        await post("/api/player/join-lobby", {
          sessionId: id,
          partyId: "renderer-target",
        })
      ).status,
    ).toBe(400);
    const clicks = await Promise.all([
      post("/api/player/join-lobby", { sessionId: id }),
      post("/api/player/join-lobby", { sessionId: id }),
    ]);
    expect(clicks.map((r) => r.status).sort()).toEqual([200, 202]);
    expect(joinLeague).toHaveBeenCalledOnce();
    expect(await gateway.canRestart()).toBe(false);
    expect((await post(`/api/v1/sessions/${id}/cancel`, {})).status).toBe(200);
    expect((await assertCurrent()).session.phase).toBe("canceled");
    complete();
    await new Promise((r) => setTimeout(r, 20));
    expect(
      (await post("/api/player/join-lobby", { sessionId: id })).status,
    ).toBe(409);
  } finally {
    complete?.();
    remote.mockRestore();
    await new Promise<void>((r) => gateway.server.close(() => r()));
  }
});
it("opens League once without pairing and forwards only the detected local account for live sessions", async () => {
  const security = await import("./security");
  const { createPlayerServer } = await import("./player-server");
  const forwarded: any[] = [];
  const remote = vi
    .spyOn(security, "remoteCall")
    .mockImplementation(async (_pair, path, _method, value) => {
      if (path === "/v1/status") return { mode: "live" };
      if (path === "/v1/sessions") {
        forwarded.push(value);
        return value;
      }
      return {};
    });
  let finish!: () => void;
  const account = vi.fn(async () => ({
    phase: "ready" as const,
    riotId: "Actual#NA1",
    champions: {
      phase: "ready" as const,
      owned: ["Yasuo" as const],
      available: ["Yasuo" as const],
    },
  }));
  const open = vi.fn(async () => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return { phase: "ready" as const, riotId: "Actual#NA1" };
  });
  const gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir: join(root, "account"),
    playerLeague: { account, open, join: vi.fn() },
  });
  const url = `http://127.0.0.1:${(gateway.server.address() as { port: number }).port}`;
  const headers = {
    "X-101-Client": "protocol-v1",
    "Content-Type": "application/json",
  };
  const post = (path: string, value: unknown) =>
    fetch(url + path, { method: "POST", headers, body: JSON.stringify(value) });
  try {
    const clicks = await Promise.all([
      post("/api/player/open-league", {}),
      post("/api/player/open-league", {}),
    ]);
    expect(clicks.map((r) => r.status)).toEqual([202, 202]);
    expect(open).toHaveBeenCalledOnce();
    expect(await gateway.canRestart()).toBe(false);
    finish();
    await post("/api/pair", {
      code:
        "101pair-" + Buffer.from(JSON.stringify(pair)).toString("base64url"),
    });
    const request = {
      requestId: crypto.randomUUID(),
      setup: { lane: "Mid", player: "Yasuo", opponent: "Vex", rank: "Iron" },
      playerRiotId: "Wrong#123",
    };
    expect((await post("/api/v1/sessions", request)).status).toBe(200);
    expect(forwarded[0].playerRiotId).toBe("Actual#NA1");
    const unavailable = await post("/api/v1/sessions", {
      ...request,
      requestId: crypto.randomUUID(),
      setup: { ...request.setup, player: "Ahri" },
    });
    expect(unavailable.status).toBe(409);
    expect((await unavailable.json()).code).toBe("CHAMPION_UNAVAILABLE");
    expect(forwarded).toHaveLength(1);
    account.mockResolvedValue({ phase: "unavailable" } as never);
    expect(
      (
        await post("/api/v1/sessions", {
          ...request,
          requestId: crypto.randomUUID(),
        })
      ).status,
    ).toBe(409);
    expect(forwarded).toHaveLength(1);
  } finally {
    finish?.();
    remote.mockRestore();
    await new Promise<void>((resolve) => gateway.server.close(() => resolve()));
  }
});
it("automatically coordinates Windows pregame only during live champion select, serializes polls and keeps cancellation available", async () => {
  const security = await import("./security"),
    { createPlayerServer } = await import("./player-server");
  const id = crypto.randomUUID();
  const host: any = {
    mode: "demo",
    league: { connected: true, vexAvailable: true },
    session: {
      id,
      phase: "champion_select",
      setup: { player: "Yasuo" },
      commandIds: [],
    },
  };
  const remote = vi
    .spyOn(security, "remoteCall")
    .mockImplementation(async (_pair, path) => {
      if (path.endsWith("/cancel")) host.session.phase = "canceled";
      return path === "/v1/status" ? host : host.session;
    });
  let finish!: () => void, current!: () => Promise<any>;
  const prepareChampion = vi.fn(async (_host, check) => {
    current = check;
    await new Promise<void>((r) => {
      finish = r;
    });
    return {
      phase: "locked" as const,
      champion: "Yasuo" as const,
      keystone: "Lethal Tempo",
      runesVerified: true,
    };
  });
  const records: DiagnosticEvent[] = [];
  const prepareLane = vi.fn(async () => {});
  const gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir: join(root, "selection"),
    playerLeague: { join: vi.fn(), prepareChampion, prepareLane },
    onDiagnostic: (e) => records.push(e),
  });
  const url = `http://127.0.0.1:${(gateway.server.address() as { port: number }).port}`;
  const headers = {
    "X-101-Client": "protocol-v1",
    "Content-Type": "application/json",
  };
  const get = async () =>
    (await fetch(url + "/api/connection", { headers })).json();
  const post = (path: string, data: any) =>
    fetch(url + path, { method: "POST", headers, body: JSON.stringify(data) });
  try {
    await get();
    expect(prepareChampion).not.toHaveBeenCalled();
    await post("/api/pair", {
      code:
        "101pair-" + Buffer.from(JSON.stringify(pair)).toString("base64url"),
    });
    await get();
    expect(prepareChampion).not.toHaveBeenCalled();
    host.mode = "live";
    host.session.phase = "awaiting_ready";
    await get();
    expect(prepareChampion).not.toHaveBeenCalled();
    expect(
      (await post(`/api/v1/sessions/${id}/ready`, { championId: 157 })).status,
    ).toBe(400);
    expect(prepareLane).not.toHaveBeenCalled();
    const command = { commandId: crypto.randomUUID(), revision: 1 };
    host.session.commandIds.push(command.commandId);
    await post(`/api/v1/sessions/${id}/ready`, command);
    expect(prepareLane).not.toHaveBeenCalled();
    await post(`/api/v1/sessions/${id}/ready`, {
      ...command,
      commandId: crypto.randomUUID(),
    });
    expect(prepareLane).toHaveBeenCalledOnce();
    host.session.phase = "champion_select";
    await Promise.all([get(), get(), get()]);
    expect(prepareChampion).toHaveBeenCalledOnce();
    expect(await gateway.canRestart()).toBe(false);
    expect((await post(`/api/v1/sessions/${id}/cancel`, {})).status).toBe(200);
    expect((await current()).session.phase).toBe("canceled");
    finish();
    await vi.waitFor(async () =>
      expect((await get()).playerLeague.pregame.phase).toBe("locked"),
    );
    expect(prepareChampion).toHaveBeenCalledOnce();
    expect(records).toContainEqual(
      expect.objectContaining({
        event: "pregame_setup",
        side: "player",
        pregamePhase: "locked",
        runesVerified: true,
      }),
    );
    expect(JSON.stringify(records)).not.toContain(pair.token);
    expect(
      (await post("/api/player/pick-champion", { championId: 157 })).status,
    ).toBe(404);
  } finally {
    finish?.();
    remote.mockRestore();
    await new Promise<void>((r) => gateway.server.close(() => r()));
  }
});
it("sends only local verified lock reports internally and never forwards Ready after a rune failure", async () => {
  const security = await import("./security"),
    { createPlayerServer } = await import("./player-server");
  const id = crypto.randomUUID();
  const host: any = {
    mode: "live",
    league: { connected: true },
    session: {
      id,
      phase: "awaiting_ready",
      commandIds: [],
      setup: { player: "Yasuo", rank: "Iron" },
    },
  };
  const reports: any[] = [],
    ready: any[] = [];
  const remote = vi
    .spyOn(security, "remoteCall")
    .mockImplementation(async (_pair, path, _method, payload) => {
      if (path.endsWith("/player-selection")) {
        reports.push(payload);
        host.session.playerSelection = payload;
      }
      if (path.endsWith("/ready")) ready.push(payload);
      return path === "/v1/status" ? host : host.session;
    });
  const prepareLane = vi.fn(async () => {
    throw Object.assign(
      new ProtocolError(
        "RUNES_REJECTED",
        "Temporary runes rejected (HTTP 400).",
      ),
      { httpStatus: 400, step: "rune_create" },
    );
  });
  const prepareChampion = vi.fn(async () => ({
    phase: "locked" as const,
    champion: "Yasuo" as const,
    gameId: 99,
    runesVerified: true,
    runeTemporary: true,
  }));
  const records: DiagnosticEvent[] = [];
  const gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir: join(root, "proof"),
    playerLeague: { join: vi.fn(), prepareLane, prepareChampion },
    onDiagnostic: (e) => records.push(e),
  });
  const url = `http://127.0.0.1:${(gateway.server.address() as { port: number }).port}`;
  const headers = {
    "X-101-Client": "protocol-v1",
    "Content-Type": "application/json",
  };
  const post = (path: string, body: unknown) =>
    fetch(url + path, { method: "POST", headers, body: JSON.stringify(body) });
  const get = () => fetch(url + "/api/connection", { headers });
  try {
    await post("/api/pair", {
      code:
        "101pair-" + Buffer.from(JSON.stringify(pair)).toString("base64url"),
    });
    expect(
      (
        await post(`/api/v1/sessions/${id}/ready`, {
          commandId: crypto.randomUUID(),
          revision: 1,
        })
      ).status,
    ).toBe(409);
    expect(ready).toHaveLength(0);
    expect(records).toContainEqual(
      expect.objectContaining({
        code: "RUNES_REJECTED",
        httpStatus: 400,
        errorStep: "rune_create",
        operation: "ready",
      }),
    );
    host.session.phase = "champion_select";
    await Promise.all([get(), get(), get()]);
    await vi.waitFor(() => expect(reports).toHaveLength(1));
    expect(reports[0]).toEqual({
      phase: "locked",
      champion: "Yasuo",
      gameId: 99,
      runesVerified: true,
    });
    await get();
    await get();
    expect(reports).toHaveLength(1);
    expect(
      (await post(`/api/v1/sessions/${id}/player-selection`, reports[0]))
        .status,
    ).toBe(404);
    expect(reports).toHaveLength(1);
  } finally {
    remote.mockRestore();
    await new Promise<void>((resolve) => gateway.server.close(() => resolve()));
  }
});
it("coalesces Windows cleanup, reports it internally and refuses renderer cleanup spoofing", async () => {
  const security = await import("./security"),
    { createPlayerServer } = await import("./player-server");
  const id = crypto.randomUUID();
  const host: any = {
    mode: "live",
    league: { connected: true },
    session: {
      id,
      phase: "failed",
      setup: { player: "Yasuo" },
      cleanup: { host: { phase: "left" }, player: { phase: "pending" } },
    },
  };
  const reports: any[] = [];
  const remote = vi
    .spyOn(security, "remoteCall")
    .mockImplementation(async (_p, path, _m, body) => {
      if (path.endsWith("/player-cleanup")) {
        reports.push(body);
        host.session.cleanup.player = body;
      }
      return path === "/v1/status" ? host : host.session;
    });
  let release!: (v: any) => void;
  const cleanup = vi.fn(
    () =>
      new Promise<any>((r) => {
        release = r;
      }),
  );
  const gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir: root,
    playerLeague: { cleanup, join: async () => {} },
  });
  const url = `http://127.0.0.1:${(gateway.server.address() as any).port}`;
  const headers = {
    "X-101-Client": "protocol-v1",
    "Content-Type": "application/json",
  };
  const get = () => fetch(url + "/api/connection", { headers });
  try {
    await fetch(url + "/api/pair", {
      method: "POST",
      headers,
      body: JSON.stringify({
        code:
          "101pair-" + Buffer.from(JSON.stringify(pair)).toString("base64url"),
      }),
    });
    await Promise.all([get(), get(), get()]);
    expect(cleanup).toHaveBeenCalledOnce();
    expect(await gateway.canRestart()).toBe(false);
    release({ phase: "left" });
    await vi.waitFor(() => expect(reports).toHaveLength(1));
    await get();
    await get();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(
      (
        await fetch(url + `/api/v1/sessions/${id}/player-cleanup`, {
          method: "POST",
          headers,
          body: JSON.stringify({ phase: "left" }),
        })
      ).status,
    ).toBe(404);
    expect(reports).toEqual([{ phase: "left" }]);
    expect(await gateway.canRestart()).toBe(true);
  } finally {
    remote.mockRestore();
    await new Promise<void>((r) => gateway.server.close(() => r()));
  }
});

it("a cleaned-up historical match does not block teaching, and teaching prevents background practice mutations", async () => {
  const security = await import("./security"), { createPlayerServer } = await import("./player-server");
  const host: any = { mode: "live", league: { connected: true }, session: { id: crypto.randomUUID(), phase: "canceled", setup: { player: "Yasuo" }, cleanup: { host: { phase: "left" }, player: { phase: "left" } } } };
  const remote = vi.spyOn(security, "remoteCall").mockImplementation(async () => host);
  const cleanup = vi.fn(async () => ({ phase: "left" as const })), prepareChampion = vi.fn();
  let localActive = false;
  const gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir: join(root, "teaching-practice-boundary"),
    playerLeague: { cleanup, prepareChampion, join: async () => {} },
    localMatchActive: () => localActive,
  });
  const url = `http://127.0.0.1:${(gateway.server.address() as any).port}`;
  const headers = { "X-101-Client": "protocol-v1", "Content-Type": "application/json" };
  try {
    await fetch(url + "/api/pair", { method: "POST", headers, body: JSON.stringify({ code: "101pair-" + Buffer.from(JSON.stringify(pair)).toString("base64url") }) });
    await fetch(url + "/api/connection", { headers });
    expect(await gateway.practiceActive()).toBe(false);
    localActive = true;
    host.session.cleanup.player.phase = "pending";
    await fetch(url + "/api/connection", { headers });
    expect(cleanup).not.toHaveBeenCalled();
    host.session.phase = "champion_select";
    await fetch(url + "/api/connection", { headers });
    expect(prepareChampion).not.toHaveBeenCalled();
    expect(await gateway.canRestart()).toBe(false);
    for (const path of ["/api/v1/sessions", "/api/player/join-lobby", "/api/player/open-league"]) {
      const response = await fetch(url + path, { method: "POST", headers, body: "{}" });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "TEACHING_ACTIVE" });
    }
  } finally {
    remote.mockRestore();
    await new Promise<void>(r => gateway.server.close(() => r()));
  }
});

it("an idle Windows teaching client can update before its first recording with an offline Mac", async () => {
  const security = await import("./security"), { createPlayerServer } = await import("./player-server");
  const remote = vi.spyOn(security, "remoteCall").mockResolvedValue({ mode: "live", league: { connected: false } });
  let active = false;
  const gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir: join(root, "idle-teaching-update"),
    localRestartReady: () => !active,
    localMatchActive: () => active,
  });
  const url = `http://127.0.0.1:${(gateway.server.address() as any).port}`;
  try {
    const paired = await fetch(url + "/api/pair", { method: "POST", headers: { "X-101-Client": "protocol-v1", "Content-Type": "application/json" }, body: JSON.stringify({ code: "101pair-" + Buffer.from(JSON.stringify(pair)).toString("base64url") }) });
    expect(paired.status).toBe(200);
    remote.mockRejectedValue(new Error("Mac offline"));
    active = true;
    expect(await gateway.canRestart()).toBe(false);
    active = false;
    expect(await gateway.canRestart()).toBe(true);
  } finally {
    remote.mockRestore();
    await new Promise<void>(r => gateway.server.close(() => r()));
  }
});

it("Windows teaching does not require an online Mac, while a known active practice remains blocked", async () => {
  const security = await import("./security"), { createPlayerServer } = await import("./player-server");
  const host: any = { mode: "live", league: { connected: true }, session: undefined };
  const remote = vi.spyOn(security, "remoteCall").mockImplementation(async () => host);
  let localFinished = false, localActive = false;
  const gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir: join(root, "teaching-offline-host"),
    localRestartReady: () => localFinished,
    localMatchActive: () => localActive,
  });
  const url = `http://127.0.0.1:${(gateway.server.address() as any).port}`;
  const headers = { "X-101-Client": "protocol-v1", "Content-Type": "application/json" };
  try {
    await fetch(url + "/api/pair", { method: "POST", headers, body: JSON.stringify({ code: "101pair-" + Buffer.from(JSON.stringify(pair)).toString("base64url") }) });
    expect(await gateway.practiceActive()).toBe(false);
    remote.mockRejectedValue(new Error("Mac offline"));
    expect(await gateway.practiceActive()).toBe(false);
    expect(await gateway.canRestart()).toBe(false);
    remote.mockImplementation(async () => host);
    host.session = { id: crypto.randomUUID(), phase: "waiting_for_player" };
    expect(await gateway.practiceActive()).toBe(true);
    remote.mockRejectedValue(new Error("Mac offline"));
    expect(await gateway.practiceActive()).toBe(true);
    localFinished = true;
    expect(await gateway.canRestart()).toBe(false);
    host.session.phase = "canceled";
    remote.mockImplementation(async () => host);
    expect(await gateway.practiceActive()).toBe(false);
    remote.mockRejectedValue(new Error("Mac offline"));
    localActive = true; // Saving a recording must still block restart.
    expect(await gateway.canRestart()).toBe(false);
    localActive = false;
    expect(await gateway.canRestart()).toBe(true);
  } finally {
    remote.mockRestore();
    await new Promise<void>(r => gateway.server.close(() => r()));
  }
});

it("delivers bounded private review packets through pinned TLS and Windows gateway without new credentials", async () => {
  const { ReviewInbox } = await import("./review-inbox");
  const { verificationBundleSchema } = await import("../shared/verification");
  const { createPlayerServer } = await import("./player-server");
  const fixture = JSON.parse(
    readFileSync("tests/fixtures/verification.json", "utf8"),
  );
  fixture.id = "private-review-test";
  fixture.frames[0].predictions = { padding: "x".repeat(300000) };
  const inbox = new ReviewInbox(join(root, "bot/verification/inbox"));
  const item = await inbox.enqueue(verificationBundleSchema.parse(fixture));
  expect(
    (await inbox.enqueue(verificationBundleSchema.parse(fixture))).packetId,
  ).toBe(item.packetId);
  await expect(
    remoteCall({ ...pair, token: "0".repeat(64) }, "/v1/verify/inbox"),
  ).rejects.toMatchObject({ status: 401 });
  await expect(
    remoteCall(pair, `/v1/verify/reviews/${item.packetId}`),
  ).rejects.toThrow("too large");
  const rows = await remoteCall<any>(pair, "/v1/verify/inbox");
  expect(rows.reviews[0].reviewId).toBe(fixture.id);
  const playerDir = join(root, "review-player");
  mkdirSync(join(playerDir, "player"), { recursive: true });
  writeFileSync(join(playerDir, "player/pairing.json"), JSON.stringify(pair));
  const gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir: playerDir,
  });
  const url = `http://127.0.0.1:${(gateway.server.address() as any).port}`;
  try {
    const bad = await fetch(url + "/api/verify/inbox");
    expect(bad.status).toBe(403);
    const response = await fetch(url + `/api/verify/reviews/${item.packetId}`, {
      headers: { "X-101-Client": "protocol-v1" },
    });
    expect(response.ok).toBe(true);
    const raw = await response.text();
    const { createHash } = await import("node:crypto");
    expect(createHash("sha256").update(raw).digest("hex")).toBe(item.sha256);
    expect(JSON.parse(raw).frames).toEqual(fixture.frames);
    expect(raw).not.toContain(pair.token);
    await expect(
      remoteCall(pair, "/v1/status", "GET", undefined, {
        maxBytes: 25_000_000,
      }),
    ).rejects.toThrow("restricted");
    await expect(
      remoteCall(pair, `/v1/verify/reviews/${item.packetId}`, "POST"),
    ).rejects.toMatchObject({ status: 404 });
    const { unlinkSync } = await import("node:fs");
    unlinkSync(join(inbox.root, `${item.packetId}.json`));
    const missing = await fetch(url + `/api/verify/reviews/${item.packetId}`, {
      headers: { "X-101-Client": "protocol-v1" },
    });
    expect(missing.status).toBe(404);
    expect((await inbox.enqueue(verificationBundleSchema.parse(fixture))).packetId).toBe(item.packetId);
    expect((await inbox.packet(item.packetId)).id).toBe(fixture.id);
    const changed = structuredClone(fixture);
    changed.frames[0].predictions = { changed: true };
    await expect(
      inbox.enqueue(verificationBundleSchema.parse(changed)),
    ).rejects.toThrow("different content");
  } finally {
    await new Promise<void>((resolve) => gateway.server.close(() => resolve()));
  }
}, 20000);

it("delivers Python-finalized packet bytes and provenance through both private gateways", async () => {
  const { execFileSync } = await import("node:child_process");
  const { createHash } = await import("node:crypto");
  const { ReviewInbox } = await import("./review-inbox");
  const { createPlayerServer } = await import("./player-server");
  const { recordedPrediction } = await import("../shared/verification");
  const base = join(root, "producer-runs"), source = join(base, "20261005T160230.120271Z");
  mkdirSync(source, { recursive: true });
  const fixture = JSON.parse(readFileSync("tests/fixtures/verification.json", "utf8"));
  const frame = fixture.frames[0];
  const extension = frame.image.startsWith("data:image/png") ? "png" : "jpg";
  writeFileSync(join(source, `vision-failure-00.${extension}`), Buffer.from(frame.image.split(",")[1], "base64"));
  writeFileSync(join(source, "vision-failure-00.json"), JSON.stringify({
    captureTiming: { frameId: frame.provenance.frameId, at: frame.provenance.captureMonotonic },
    gameTime: frame.provenance.gameTime, vision: { ready: false, reason: "original fixture", minionCounts: { ally: 2, enemy: 0 } },
  }));
  writeFileSync(join(source, "source-provenance.json"), JSON.stringify({ commit: "a".repeat(40) }));
  writeFileSync(join(source, "summary.json"), "{}");
  writeFileSync(join(source, "shadow-config.json"), '{"enabled":false}');
  const inbox = new ReviewInbox(join(root, "bot/verification/inbox"));
  const run = () => JSON.parse(execFileSync(process.env.ONE01_BOT_PYTHON ?? (process.platform === "win32" ? "python" : "python3"), ["-c",
    "import sys,json;sys.path.insert(0,'host/bot');from review_packets import queue_run_review;print(json.dumps(queue_run_review(sys.argv[1],base=sys.argv[2],destination=sys.argv[3])))",
    source, base, inbox.root], { encoding: "utf8" }));
  expect(run()).toMatchObject({ status: "queued", frames: 1 });
  const item = (await inbox.list()).find(r => r.reviewId === "run-20261005T160230.120271Z")!;
  expect(run()).toMatchObject({ status: "queued", frames: 1 });
  const dataDir = join(root, "producer-player");
  mkdirSync(join(dataDir, "player"), { recursive: true });
  writeFileSync(join(dataDir, "player/pairing.json"), JSON.stringify(pair));
  const player = await createPlayerServer("Player", 0, false, undefined, { dataDir });
  const operator = await createPlayerServer("Bot Host", 0, false, pair.url, { dataDir: root });
  try {
    for (const gateway of [player, operator]) {
      const url = `http://127.0.0.1:${(gateway.server.address() as any).port}`;
      const headers = { "x-101-client": "protocol-v1" };
      expect((await fetch(url + "/api/verify/inbox", { headers: { ...headers, Origin: "https://foreign.example" } })).status).toBe(403);
      const index = await (await fetch(url + "/api/verify/inbox", { headers })).json();
      expect(index.reviews.some((r: any) => r.packetId === item.packetId)).toBe(true);
      const response = await fetch(url + `/api/verify/reviews/${item.packetId}`, { headers });
      expect(response.status).toBe(200);
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(bytes.length).toBe(item.bytes);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(item.sha256);
      const packet = JSON.parse(bytes.toString());
      expect(packet.annotations).toEqual([]);
      expect(recordedPrediction(packet.frames[0])?.minions).toEqual({ ally: 2, enemy: 0 });
      expect(packet.frames[0].provenance.frameId).toBe(frame.provenance.frameId);
    }
  } finally {
    await Promise.all([player, operator].map(g => new Promise<void>(r => g.server.close(() => r()))));
  }
}, 20000);

it("bounds interrupted, slow, malformed and oversized private packet responses without weakening auth", async () => {
  const https = await import("node:https");
  const { setupHost } = await import("./config");
  const config = setupHost();
  let behavior = "interrupted";
  const fixture = https.createServer({ cert: readFileSync(config.certFile), key: readFileSync(config.keyFile) }, (req, res) => {
    if (req.headers.authorization !== `Bearer ${pair.token}`) { res.writeHead(401); res.end('{"error":"denied"}'); return; }
    if (behavior === "malformed") { res.end("{"); return; }
    if (behavior === "oversized") { res.end(JSON.stringify({ value: "x".repeat(500) })); return; }
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "9999" });
    res.write('{"frames":[');
    if (behavior === "interrupted") { setTimeout(() => res.destroy(), 10); return; }
    const interval = setInterval(() => res.write(" "), 10);
    res.on("close", () => clearInterval(interval));
  });
  await new Promise<void>(r => fixture.listen(0, "127.0.0.1", r));
  const target = { ...pair, url: `https://127.0.0.1:${(fixture.address() as any).port}` };
  const path = `/v1/verify/reviews/${"d".repeat(64)}`;
  try {
    await expect(remoteCall(target, path)).rejects.toThrow(/interrupted|aborted/);
    behavior = "slow";
    await expect(remoteCall(target, path, "GET", undefined, { timeoutMs: 80 })).rejects.toThrow("timed out");
    behavior = "malformed";
    await expect(remoteCall(target, path)).rejects.toThrow("Invalid host response");
    behavior = "oversized";
    await expect(remoteCall(target, path, "GET", undefined, { maxBytes: 100 })).rejects.toThrow("too large");
    await expect(remoteCall({ ...target, token: "0".repeat(64) }, path)).rejects.toMatchObject({ status: 401 });
    await expect(remoteCall({ ...target, fingerprint: "0".repeat(64) }, path)).rejects.toThrow("certificate changed");
    await expect(remoteCall(target, path, "GET", undefined, { maxBytes: NaN })).rejects.toThrow("bounds");
  } finally {
    await new Promise<void>(r => fixture.close(() => r()));
  }
});
