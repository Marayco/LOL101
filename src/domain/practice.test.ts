import { afterEach, expect, it, vi } from "vitest";
import { PracticeController } from "./practice";
import { defaultSetup } from "./catalog";
import {
  ProtocolError,
  type ConnectionStatus,
  type Session,
} from "../../shared/protocol";
import type { PlayerTransport } from "../host/transport";
const s = (): Session => ({
  id: crypto.randomUUID(),
  requestId: crypto.randomUUID(),
  setup: defaultSetup,
  playerRiotId: "Player#101",
  phase: "awaiting_ready",
  revision: 3,
  createdAt: 1,
  updatedAt: 1,
  elapsed: 0,
  lobby: { name: "101-test", password: "test" },
  participants: [],
  playerReady: false,
  hostReady: true,
  privateConfirmed: true,
  verified: true,
  startIssued: false,
  message: "Ready",
  commandIds: [],
});
function fixture(session?: Session) {
  let c: ConnectionStatus = {
    role: "Player",
    paired: true,
    reachable: true,
    host: {
      protocolVersion: 1,
      role: "Bot Host",
      hostId: "host",
      mode: "demo",
      ready: true,
      available: true,
      recoveryRequired: false,
      revision: 3,
      league: {
        connected: true,
        vexAvailable: true,
        idle: true,
        phase: "None",
        capabilities: {
          observe: true,
          createLobby: true,
          startLobby: true,
          championSelect: true,
          combatAI: false,
        },
      },
      session,
    },
  };
  const transport: PlayerTransport = {
    connection: vi.fn(async () => c),
    post: vi.fn(async () => ({}) as any),
  };
  const controller = new PracticeController(defaultSetup, transport);
  return { controller, transport, connection: c };
}
afterEach(() => vi.restoreAllMocks());
it("retains request identity after a lost response and guards repeated clicks", async () => {
  const { controller, transport } = fixture();
  await controller.refresh();
  vi.mocked(transport.post).mockRejectedValueOnce(new Error("Lost response"));
  await controller.startQueue();
  const first = vi.mocked(transport.post).mock.calls[0][1];
  await Promise.all([controller.startQueue(), controller.startQueue()]);
  expect(transport.post).toHaveBeenCalledTimes(2);
  expect(vi.mocked(transport.post).mock.calls[1][1]).toEqual(first);
});
it("does not start locally while disconnected and resumes the same observed session", async () => {
  const { controller, connection } = fixture(s());
  await controller.refresh();
  expect(controller.getSnapshot().phase).toBe("ready");
  connection.reachable = false;
  await controller.refresh();
  expect(controller.getSnapshot().phase).toBe("ready");
  expect(controller.getSnapshot().connection.reachable).toBe(false);
  connection.reachable = true;
  connection.host!.session!.phase = "loading";
  await controller.refresh();
  expect(controller.getSnapshot().phase).toBe("loading");
});
it("retains command identity on network errors, then refreshes stale state for a new confirmation", async () => {
  const { controller, transport, connection } = fixture(s());
  await controller.refresh();
  vi.mocked(transport.post).mockRejectedValueOnce(new Error("Network lost"));
  await controller.accept();
  const first = vi.mocked(transport.post).mock.calls[0][1];
  vi.mocked(transport.post).mockRejectedValueOnce(
    new ProtocolError("STALE_STATE", "Review current state"),
  );
  connection.host!.session!.revision++;
  await controller.accept();
  expect(vi.mocked(transport.post).mock.calls[1][1]).toEqual(first);
  await controller.accept();
  expect(vi.mocked(transport.post).mock.calls[2][1]).not.toEqual(first);
});
it("returns to setup after cancellation and preserves edits through polling", async () => {
  const { controller, connection, transport } = fixture(s());
  await controller.refresh();
  vi.mocked(transport.post).mockImplementation(async () => {
    connection.host!.session!.phase = "canceled";
    return {} as any;
  });
  await controller.back();
  expect(controller.getSnapshot().phase).toBe("setup");
  controller.updateSetup({ player: "Lux" });
  await controller.refresh();
  expect(controller.getSnapshot().setup.player).toBe("Lux");
});
it("repeats a completed setup with a fresh request and produces sample review only in demo mode", async () => {
  const { controller, connection, transport } = fixture({
    ...s(),
    phase: "completed",
  });
  await controller.refresh();
  expect(controller.getSnapshot().result).toBeDefined();
  await controller.repeat();
  expect(transport.post).toHaveBeenCalledWith(
    "/v1/sessions",
    expect.objectContaining({ setup: defaultSetup }),
  );
  connection.host!.mode = "live";
  connection.host!.session = s();
  connection.host!.session.phase = "completed";
  await controller.refresh();
  expect(controller.getSnapshot().result).toBeUndefined();
});

it("preserves local configuration when an old failed session is observed after startup", async () => {
  const { transport } = fixture({
    ...s(),
    phase: "failed",
    setup: { ...defaultSetup, player: "Lux" },
  });
  const controller = new PracticeController(
    { ...defaultSetup, lane: "Top", rank: "Gold" },
    transport,
  );
  await controller.refresh();
  expect(controller.getSnapshot().setup).toEqual({
    ...defaultSetup,
    lane: "Top",
    rank: "Gold",
  });
});
