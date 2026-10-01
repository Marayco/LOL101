import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { localAddress, type Pairing } from "./security";
const requestSchema = z
  .object({
    kind: z.literal("101.discover"),
    version: z.literal(1),
    nonce: z.string().regex(/^[a-f0-9]{32}$/),
  })
  .strict();
const replySchema = z
  .object({
    kind: z.literal("101.host"),
    version: z.literal(1),
    nonce: z.string().regex(/^[a-f0-9]{32}$/),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    port: z.number().int().min(1).max(65535),
  })
  .strict();
export const DISCOVERY_PORT = 7442;
export function broadcasts() {
  return [
    ...new Set(
      Object.values(networkInterfaces())
        .flat()
        .filter(
          (a) => a?.family === "IPv4" && !a.internal && localAddress(a.address),
        )
        .map((a) => {
          const ip = a!.address.split(".").map(Number),
            mask = a!.netmask.split(".").map(Number);
          return ip.map((v, i) => v | (~mask[i] & 255)).join(".");
        }),
    ),
  ];
}
/** Public discovery hints only. No tokens, TLS keys, commands or session data. */
export async function startDiscoveryResponder(
  fingerprint: string,
  httpsPort: number,
  port = DISCOVERY_PORT,
  bind = "0.0.0.0",
) {
  const socket = createSocket("udp4");
  const lastReply = new Map<string, number>();
  socket.on("message", (raw, peer) => {
    if (raw.length > 256 || !localAddress(peer.address)) return;
    try {
      const request = requestSchema.parse(JSON.parse(raw.toString()));
      const now = Date.now();
      if (now - (lastReply.get(peer.address) ?? 0) < 1000) return;
      lastReply.set(peer.address, now);
      for (const [address, time] of lastReply)
        if (now - time > 10000) lastReply.delete(address);
      const reply = replySchema.parse({
        kind: "101.host",
        version: 1,
        nonce: request.nonce,
        fingerprint,
        port: httpsPort,
      });
      socket.send(
        Buffer.from(JSON.stringify(reply)),
        peer.port,
        peer.address,
        () => {},
      );
    } catch {
      /* Never reflect invalid or large packets. */
    }
  });
  try {
    await new Promise<void>((done, reject) => {
      socket.once("error", reject);
      socket.bind(port, bind, done);
    });
  } catch (error) {
    try {
      socket.close();
    } catch {
      /* Bind never completed. */
    }
    throw error;
  }
  socket.removeAllListeners("error");
  socket.on("error", () => {});
  return socket;
}
/** Finds addresses of the already-pinned host; never establishes new trust. */
export function discoverTrustedHost(
  pairing: Pairing,
  options: { port?: number; destinations?: string[]; timeout?: number } = {},
): Promise<string[]> {
  return new Promise((done) => {
    const socket = createSocket("udp4"),
      nonce = randomBytes(16).toString("hex"),
      found = new Set<string>();
    let finished = false;
    const timer = setTimeout(finish, options.timeout ?? 1200);
    function finish() {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        /* Socket may have failed to bind. */
      }
      done([...found]);
    }
    socket.on("error", finish);
    socket.on("message", (raw, peer) => {
      if (raw.length > 512 || !localAddress(peer.address) || found.size >= 8)
        return;
      try {
        const reply = replySchema.parse(JSON.parse(raw.toString()));
        if (reply.nonce !== nonce || reply.fingerprint !== pairing.fingerprint)
          return;
        found.add(`https://${peer.address}:${reply.port}`);
      } catch {
        /* Network replies are untrusted. */
      }
    });
    socket.bind(0, "0.0.0.0", () => {
      if (finished) return;
      try {
        socket.setBroadcast(true);
        const request = Buffer.from(
          JSON.stringify({ kind: "101.discover", version: 1, nonce }),
        );
        for (const target of options.destinations ?? broadcasts())
          socket.send(
            request,
            options.port ?? DISCOVERY_PORT,
            target,
            () => {},
          );
      } catch {
        finish();
      }
    });
  });
}
