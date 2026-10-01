import { createSocket, type Socket } from "node:dgram";
import { afterEach, expect, it } from "vitest";
import { discoverTrustedHost, startDiscoveryResponder } from "./discovery";
import type { Pairing } from "./security";
const sockets: Socket[] = [];
const pairing: Pairing = {
  version: 1,
  url: "https://127.0.0.1:7443",
  fingerprint: "a".repeat(64),
  certificate: "private-certificate-placeholder",
  token: "secret-token-not-for-discovery",
};
afterEach(() => {
  sockets.splice(0).forEach((socket) => {
    try {
      socket.close();
    } catch {}
  });
});
it("discovers only the pinned host and sends no credential in its request or reply", async () => {
  const responder = await startDiscoveryResponder(
    pairing.fingerprint,
    7443,
    0,
    "127.0.0.1",
  );
  sockets.push(responder);
  const requests: string[] = [];
  responder.on("message", (raw) => requests.push(raw.toString()));
  const found = await discoverTrustedHost(pairing, {
    destinations: ["127.0.0.1"],
    port: responder.address().port,
    timeout: 150,
  });
  expect(found).toEqual(["https://127.0.0.1:7443"]);
  expect(requests).toHaveLength(1);
  expect(requests[0]).not.toContain(pairing.token);
  expect(requests[0]).not.toContain(pairing.certificate);
  expect(Object.keys(JSON.parse(requests[0])).sort()).toEqual([
    "kind",
    "nonce",
    "version",
  ]);
});
it("ignores spoofed fingerprints, stale nonces, extra secrets and oversized packets", async () => {
  const responder = createSocket("udp4");
  sockets.push(responder);
  await new Promise<void>((done) => responder.bind(0, "127.0.0.1", done));
  responder.on("message", (raw, peer) => {
    const request = JSON.parse(raw.toString());
    const reply = {
      kind: "101.host",
      version: 1,
      nonce: request.nonce,
      fingerprint: pairing.fingerprint,
      port: 7443,
    };
    for (const payload of [
      { ...reply, fingerprint: "b".repeat(64) },
      { ...reply, nonce: "0".repeat(32) },
      { ...reply, token: "secret" },
      { ...reply, port: 0 },
      { ...reply, padding: "x".repeat(1000) },
    ])
      responder.send(
        Buffer.from(JSON.stringify(payload)),
        peer.port,
        peer.address,
      );
  });
  expect(
    await discoverTrustedHost(pairing, {
      destinations: ["127.0.0.1"],
      port: responder.address().port,
      timeout: 150,
    }),
  ).toEqual([]);
});
it("times out cleanly when no trusted host is available", async () => {
  const responder = createSocket("udp4");
  sockets.push(responder);
  await new Promise<void>((done) => responder.bind(0, "127.0.0.1", done));
  expect(
    await discoverTrustedHost(pairing, {
      destinations: ["127.0.0.1"],
      port: responder.address().port,
      timeout: 50,
    }),
  ).toEqual([]);
});
it("does not reflect command packets or credentials through the discovery responder", async () => {
  const responder = await startDiscoveryResponder(
    pairing.fingerprint,
    7443,
    0,
    "127.0.0.1",
  );
  sockets.push(responder);
  const client = createSocket("udp4");
  sockets.push(client);
  await new Promise<void>((done) => client.bind(0, "127.0.0.1", done));
  let replies = 0;
  client.on("message", () => replies++);
  for (const value of [
    { kind: "101.command", command: "start" },
    {
      kind: "101.discover",
      version: 1,
      nonce: "0".repeat(32),
      token: "secret",
    },
  ])
    client.send(
      Buffer.from(JSON.stringify(value)),
      responder.address().port,
      "127.0.0.1",
    );
  await new Promise((done) => setTimeout(done, 80));
  expect(replies).toBe(0);
});
