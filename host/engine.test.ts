import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { privateLobbyName, HostEngine, type Journal } from "./engine";
import { SimulatedLeagueAdapter } from "./adapters/simulated";
import type {
  Session,
  SessionRequest,
  CleanupState,
  LeagueObservation,
} from "../shared/protocol";
import type { LeagueAdapter } from "./adapters/types";
let now: number, adapter: SimulatedLeagueAdapter, engine: HostEngine;
const request = (): SessionRequest => ({
  requestId: randomUUID(),
  setup: { lane: "Mid", player: "Ahri", opponent: "Vex", rank: "Iron" },
  playerRiotId: "Player#101",
});
const cmd = (s: Session) => ({ commandId: randomUUID(), revision: s.revision });
const current = () => engine.status().session!;
async function readyRoom() {
  await engine.request(request());
  await engine.tick();
  now += 1100;
  await engine.tick();
  await engine.command(current().id, "demo_join", cmd(current()));
  await engine.tick();
  await engine.tick();
  expect(current().phase).toBe("awaiting_ready");
}
async function start() {
  await readyRoom();
  await engine.command(current().id, "ready", cmd(current()));
  await engine.tick();
}
beforeEach(async () => {
  now = 100000;
  adapter = new SimulatedLeagueAdapter(() => now);
  engine = new HostEngine(adapter, "host", undefined, undefined, () => now);
  await engine.tick();
});
it("rejects unimplemented ranks before preparing any lobby", async () => {
  const prepare = vi.spyOn(adapter,"prepare");
  for(const rank of ["Bronze","Gold","Challenger"] as const) {
    await expect(engine.request({...request(),setup:{...request().setup,rank}})).rejects.toMatchObject({code:"IRON_ONLY"});
  }
  expect(prepare).not.toHaveBeenCalled();
  expect(engine.status().session).toBeUndefined();
});
it("holds new requests until both computers leave, then automatically releases recovery without a Mac click", async () => {
  const observation: LeagueObservation = {
    connected: true,
    idle: true,
    phase: "None",
    vexAvailable: true,
    hostRiotId: "Host#101",
    capabilities: {
      observe: true,
      createLobby: true,
      startLobby: true,
      championSelect: true,
      combatAI: false,
    },
  };
  const cleanup = vi.fn(async (): Promise<CleanupState> => ({ phase: "left" }));
  const live: LeagueAdapter = {
    mode: "live",
    observe: async () => observation,
    prepare: async () => {},
    start: async () => {},
    cancel: async () => {},
    cleanup,
  };
  const e = new HostEngine(live, "host");
  await e.tick();
  const s = await e.request(request());
  const cancel = cmd(s);
  await Promise.all([
    e.command(s.id, "cancel", cancel),
    e.command(s.id, "cancel", cancel),
  ]);
  expect(cleanup).toHaveBeenCalledOnce();
  expect(e.status()).toMatchObject({
    ready: false,
    recoveryRequired: true,
    session: {
      cleanup: { host: { phase: "left" }, player: { phase: "pending" } },
    },
  });
  await expect(e.request(request())).rejects.toMatchObject({
    code: "HOST_NOT_READY",
  });
  await e.reportPlayerCleanup(s.id, {
    phase: "pending",
    code: "CLEANUP_OFFLINE",
  });
  await e.tick();
  expect(e.status().ready).toBe(false);
  await e.reportPlayerCleanup(s.id, { phase: "left" });
  expect(e.status()).toMatchObject({ ready: true, recoveryRequired: false });
  const next = await e.request(request());
  expect(next.id).not.toBe(s.id);
  await expect(
    e.reportPlayerCleanup(s.id, { phase: "left" }),
  ).rejects.toMatchObject({ code: "CLEANUP_CONTEXT" });
});
it("resumes failed-session cleanup after restart and keeps retrying an unavailable Mac safely", async () => {
  const cleanup = vi.fn(async (): Promise<CleanupState> => ({
    phase: "pending",
    code: "CLEANUP_OFFLINE",
  }));
  const live: LeagueAdapter = {
    mode: "live",
    observe: async () => ({
      connected: true,
      idle: true,
      phase: "None",
      vexAvailable: true,
      hostRiotId: "Host#101",
      capabilities: {
        observe: true,
        createLobby: true,
        startLobby: true,
        championSelect: true,
        combatAI: false,
      },
    }),
    prepare: async () => {},
    start: async () => {},
    cancel: async () => {},
    cleanup,
  };
  const e = new HostEngine(live, "host");
  await e.tick();
  const s = await e.request(request());
  await e.command(s.id, "cancel", cmd(s));
  const restarted = new HostEngine(live, "host", undefined, {
    sessions: [e.status().session!],
    available: true,
    recoveryRequired: true,
  });
  await restarted.tick();
  expect(cleanup).toHaveBeenCalledTimes(2);
  cleanup.mockResolvedValue({ phase: "left" });
  await restarted.reportPlayerCleanup(s.id, { phase: "left" });
  expect(restarted.status()).toMatchObject({
    ready: true,
    recoveryRequired: false,
  });
});
it("deduplicates concurrent requests, rejects changed payload and blocks a second active session", async () => {
  const r = request();
  const [a, b] = await Promise.all([engine.request(r), engine.request(r)]);
  expect(a.id).toBe(b.id);
  await expect(
    engine.request({ ...r, playerRiotId: "Other#1" }),
  ).rejects.toMatchObject({ code: "ID_CONFLICT" });
  await expect(engine.request(request())).rejects.toMatchObject({
    code: "HOST_NOT_READY",
  });
});
it("requires verified participants and readiness and issues one start intent", async () => {
  await readyRoom();
  const s = current();
  const c = cmd(s);
  await Promise.all([
    engine.command(s.id, "ready", c),
    engine.command(s.id, "ready", c),
  ]);
  await engine.tick();
  await engine.command(s.id, "ready", c);
  await engine.tick();
  expect(adapter.startCount).toBe(1);
  expect(current().phase).toBe("champion_select");
  now += 1900;
  await engine.tick();
  expect(current().phase).toBe("loading");
  now += 2200;
  await engine.tick();
  expect(current().phase).toBe("in_game");
  await engine.command(s.id, "demo_finish", cmd(current()));
  await engine.tick();
  expect(current().phase).toBe("completed");
  expect(engine.status().ready).toBe(true);
});
it.each(["sameTeam", "unexpectedPlayer"] as const)(
  "rejects %s participants before starting",
  async (key) => {
    adapter[key] = true;
    await engine.request(request());
    await engine.tick();
    now += 1100;
    await engine.tick();
    await engine.command(current().id, "demo_join", cmd(current()));
    await engine.tick();
    await engine.tick();
    expect(current().phase).toBe("failed");
    expect(adapter.startCount).toBe(0);
  },
);
it("expires readiness on the host clock and rejects late readiness", async () => {
  await readyRoom();
  const s = current();
  now += 15000;
  await expect(engine.command(s.id, "ready", cmd(s))).rejects.toMatchObject({
    code: "READY_EXPIRED",
  });
  expect(current().phase).toBe("canceled");
  expect(adapter.startCount).toBe(0);
  await engine.request(request());
});
it("clears readiness after lobby membership changes", async () => {
  await readyRoom();
  adapter.sameTeam = true;
  await engine.tick();
  expect(current()).toMatchObject({
    phase: "verifying_lobby",
    playerReady: false,
    hostReady: false,
    verified: false,
  });
  await engine.tick();
  expect(current().phase).toBe("failed");
});
it("rejects stale commands and requires local operator scope", async () => {
  await readyRoom();
  await expect(
    engine.command(current().id, "ready", {
      commandId: randomUUID(),
      revision: 0,
    }),
  ).rejects.toMatchObject({ code: "STALE_STATE" });
  await expect(
    engine.command(current().id, "host_ready", cmd(current())),
  ).rejects.toMatchObject({ code: "OPERATOR_REQUIRED" });
});
it.each(["requested", "in_game"] as const)(
  "cancels %s and permits a fresh simulated session without duplicate starts",
  async (phase) => {
    if (phase === "in_game") {
      await start();
      await engine.tick();
      now += 2000;
      await engine.tick();
      now += 2100;
      await engine.tick();
    } else await engine.request(request());
    const s = current(),
      c = cmd(s);
    await engine.command(s.id, "cancel", c);
    await engine.command(s.id, "cancel", c);
    await engine.tick();
    expect(current().phase).toBe("canceled");
    expect(engine.status().ready).toBe(true);
    const next = await engine.request(request());
    expect(next.id).not.toBe(s.id);
  },
);
it("fails on League disconnect, reconnects without replaying the request", async () => {
  await readyRoom();
  const id = current().id;
  adapter.connected = false;
  await engine.tick();
  expect(current().phase).toBe("failed");
  adapter.connected = true;
  await engine.tick();
  expect(current().id).toBe(id);
  expect(current().phase).toBe("failed");
  expect(adapter.startCount).toBe(0);
  expect(engine.status().ready).toBe(true);
});
it("recovery-locks an uncertain start and never retries it", async () => {
  adapter.start = async () => {
    adapter.startCount++;
    throw new Error("lost response");
  };
  await start();
  expect(current().phase).toBe("failed");
  expect(engine.status().recoveryRequired).toBe(true);
  await engine.tick();
  expect(adapter.startCount).toBe(1);
  await expect(engine.request(request())).rejects.toMatchObject({
    code: "HOST_NOT_READY",
  });
  await engine.acknowledgeRecovery();
  expect(engine.status().recoveryRequired).toBe(false);
});
it("persists before starting and locks unfinished sessions after restart", async () => {
  let journal: Journal | undefined;
  engine = new HostEngine(
    adapter,
    "host",
    (j) => {
      journal = structuredClone(j);
    },
    undefined,
    () => now,
  );
  await engine.tick();
  await readyRoom();
  await engine.command(current().id, "ready", cmd(current()));
  adapter.start = async () => {
    expect(journal?.sessions.at(-1)?.startIssued).toBe(true);
    adapter.startCount++;
  };
  await engine.tick();
  const restarted = new HostEngine(
    adapter,
    "host",
    undefined,
    journal,
    () => now,
  );
  await restarted.tick();
  expect(restarted.status()).toMatchObject({
    recoveryRequired: true,
    ready: false,
    session: { phase: "failed" },
  });
  expect(adapter.startCount).toBe(1);
});
it("fails on an unverified champion after start", async () => {
  await start();
  await engine.tick();
  const observe = adapter.observe.bind(adapter);
  adapter.observe = async (s) => {
    const o = await observe(s);
    o.selectedChampions![0].champion = "Lux";
    return o;
  };
  now += 2000;
  await engine.tick();
  expect(current()).toMatchObject({ phase: "failed" });
  expect(engine.status().recoveryRequired).toBe(true);
});
it("times out an uncompleted start without retrying", async () => {
  await start();
  now += 120001;
  engine.status(true);
  await engine.tick();
  expect(current().phase).toBe("failed");
  expect(engine.status().recoveryRequired).toBe(true);
  expect(adapter.startCount).toBe(1);
});
it("blocks unsupported live opponents, configures Mid automatically and accepts one readiness action", async () => {
  const simObserve = adapter.observe.bind(adapter);
  const live = {
    mode: "live" as const,
    observe: simObserve,
    prepare: adapter.prepare.bind(adapter),
    start: adapter.start.bind(adapter),
    cancel: adapter.cancel.bind(adapter),
  };
  engine = new HostEngine(live, "host", undefined, undefined, () => now);
  await engine.tick();
  await engine.operatorAvailability(true);
  await expect(
    engine.request({
      ...request(),
      setup: { ...request().setup, opponent: "Lux" },
    }),
  ).rejects.toMatchObject({ code: "DEMO_ONLY" });
  await expect(
    engine.request({ ...request(), playerRiotId: "Player" }),
  ).rejects.toMatchObject({ code: "PLAYER_ID_REQUIRED" });
  await expect(
    engine.request({ ...request(), playerRiotId: "Vex Host#101" }),
  ).rejects.toMatchObject({ code: "SAME_ACCOUNT" });
  await engine.request(request());
  await engine.tick();
  now += 1100;
  await engine.command(current().id, "private_lobby", cmd(current()), true);
  await engine.tick();
  adapter.demoJoin();
  await engine.tick();
  await engine.tick();
  expect(current().hostReady).toBe(true);
  expect(current().confirmedLane).toBe("Mid");
  await expect(
    engine.command(current().id, "lane", { ...cmd(current()), lane: "Top" }),
  ).rejects.toMatchObject({ code: "LANE_REQUIRED" });
  await engine.command(current().id, "ready", cmd(current()));
  expect(current().phase).toBe("starting");
  await engine.tick();
  expect(adapter.startCount).toBe(1);
});
it("rejects a changed or non-custom map before any start", async () => {
  await readyRoom();
  const observe = adapter.observe.bind(adapter);
  adapter.observe = async (s) => {
    const o = await observe(s);
    o.lobby!.custom = false;
    return o;
  };
  await engine.command(current().id, "ready", cmd(current()));
  await engine.tick();
  expect(current().phase).toBe("failed");
  expect(adapter.startCount).toBe(0);
});
it("fails and recovery-locks a rejected automatic champion setup without another match start", async () => {
  const pregame = vi.fn(async () => ({
    phase: "error" as const,
    champion: "Vex" as const,
    errorCode: "RUNES_REJECTED",
    error: "Rune pages full.",
  }));
  (adapter as any).prepareChampion = pregame;
  await start();
  await engine.tick();
  expect(current().phase).toBe("champion_select");
  await engine.tick();
  expect(current()).toMatchObject({
    phase: "failed",
    errorCode: "RUNES_REJECTED",
  });
  expect(engine.status().recoveryRequired).toBe(true);
  await engine.tick();
  expect(adapter.startCount).toBe(1);
  expect(pregame).toHaveBeenCalledOnce();
});

it("clears Player readiness on disconnect before a start and requires a fresh confirmation", async () => {
  await readyRoom();
  await engine.command(current().id, "ready", cmd(current()));
  now += 8001;
  await engine.tick();
  expect(current()).toMatchObject({
    phase: "awaiting_ready",
    playerReady: false,
    startIssued: false,
  });
  expect(adapter.startCount).toBe(0);
  engine.status(true);
  await engine.command(current().id, "ready", cmd(current()));
  await engine.tick();
  expect(adapter.startCount).toBe(1);
});
it("locks a Player disconnect after a start intent and never starts again on reconnect", async () => {
  await start();
  now += 8001;
  await engine.tick();
  expect(current().phase).toBe("failed");
  expect(engine.status().recoveryRequired).toBe(true);
  engine.status(true);
  await engine.tick();
  expect(adapter.startCount).toBe(1);
  expect(current().phase).toBe("failed");
});

it("generates repeatable private lobby names without numeric request fragments", () => {
  expect(privateLobbyName("9a964543-0000-4000-8000-000000000000")).toBe(
    "101-Practice-DEDAEFED",
  );
  for (let i = 0; i < 200; i++) {
    const id = crypto.randomUUID();
    const name = privateLobbyName(id);
    expect(name).toMatch(/^101-Practice-[A-F]{8}$/);
    expect(privateLobbyName(id)).toBe(name);
    expect(name.length).toBeLessThanOrEqual(24);
  }
});
