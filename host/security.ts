import { timingSafeEqual, X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
import https from "node:https";
import { z } from "zod";
import { ProtocolError } from "../shared/protocol";
export function localAddress(host: string) {
  const h = host.replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1") return true;
  if (isIP(h) !== 4) return false;
  const [a, b] = h.split(".").map(Number);
  return (
    a === 127 ||
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31)
  );
}
export function hostUrl(raw: string) {
  const url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    !localAddress(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new ProtocolError(
      "INVALID_HOST",
      "Use an HTTPS host address on the local network.",
      400,
    );
  return url.origin;
}
export const pairingSchema = z
  .object({
    version: z.literal(1),
    url: z.string(),
    token: z.string().regex(/^[a-f0-9]{64}$/),
    certificate: z.string().max(8000),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type Pairing = z.infer<typeof pairingSchema>;
export function validatePairing(value: unknown) {
  const pairing = pairingSchema.parse(value);
  pairing.url = hostUrl(pairing.url);
  if (
    new X509Certificate(pairing.certificate).fingerprint256
      .replaceAll(":", "")
      .toLowerCase() !== pairing.fingerprint
  )
    throw new ProtocolError(
      "INVALID_CERTIFICATE",
      "Pairing certificate fingerprint does not match.",
      400,
    );
  return pairing;
}
export function safeEqual(actual: string, expected: string) {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
export function remoteCall<T>(
  pairing: Pairing,
  path: string,
  method = "GET",
  body?: unknown,
  responseOptions: {
    maxBytes?: number;
    timeoutMs?: number;
    rawJSON?: boolean;
  } = {},
): Promise<T> {
  const review =
    method === "GET" && /^\/v1\/verify\/reviews\/[a-f0-9]{64}$/.test(path);
  const dataset = method === "POST" && path === "/v1/verify/datasets";
  const maxBytes = responseOptions.maxBytes ?? 256000;
  const timeoutMs = responseOptions.timeoutMs ?? 4000;
  if (
    (!review && (maxBytes > 256000 || responseOptions.rawJSON)) ||
    (!review && !dataset && timeoutMs > 4000)
  )
    return Promise.reject(
      new Error("Larger responses are restricted to read-only review packets."),
    );
  if (
    !Number.isSafeInteger(maxBytes) ||
    !Number.isSafeInteger(timeoutMs) ||
    maxBytes < 1 ||
    maxBytes > 25_000_000 ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  )
    return Promise.reject(new Error("Invalid response bounds."));
  return new Promise((resolve, reject) => {
    const url = new URL(path, hostUrl(pairing.url));
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = https.request(
      url,
      {
        method,
        agent: false,
        ca: pairing.certificate,
        rejectUnauthorized: true,
        checkServerIdentity(host, cert) {
          // The pinned host certificate includes DNS:localhost. Its stable
          // identity is the certificate, rather than a DHCP-assigned LAN IP.
          const error = checkServerIdentity("localhost", cert);
          if (error) return error;
          if (
            cert.fingerprint256.replaceAll(":", "").toLowerCase() !==
            pairing.fingerprint
          )
            return new Error("Host certificate changed. Pair again.");
        },
        headers: {
          Authorization: `Bearer ${pairing.token}`,
          ...(data
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(data),
              }
            : {}),
        },
        timeout: timeoutMs,
      },
      (res) => {
        res.on("aborted", () =>
          reject(new Error("Host response interrupted.")),
        );
        res.on("error", reject);
        res.setEncoding("utf8");
        let text = "";
        let received = 0;
        res.on("data", (chunk) => {
          received += Buffer.byteLength(chunk);
          if (received > maxBytes) {
            const error = new Error("Host response too large.");
            reject(error); // end can fire before the request's asynchronous error event.
            req.destroy(error);
            return;
          }
          text += chunk;
        });
        res.on("end", () => {
          try {
            const value = JSON.parse(text);
            if (res.statusCode && res.statusCode >= 400)
              reject(
                new ProtocolError(
                  value.code ?? "HOST_ERROR",
                  value.error ?? "Host request failed.",
                  res.statusCode,
                ),
              );
            else resolve(responseOptions.rawJSON ? text : value);
          } catch {
            reject(new Error("Invalid host response."));
          }
        });
        res.once("close", () => clearTimeout(deadline));
      },
    );
    // A slow stream must not keep a review request alive indefinitely.
    const deadline =
      review || dataset
        ? setTimeout(
            () => req.destroy(new Error("Host connection timed out.")),
            timeoutMs,
          )
        : undefined;
    deadline?.unref();
    req.on("timeout", () =>
      req.destroy(new Error("Host connection timed out.")),
    );
    req.on("error", (error) => {
      clearTimeout(deadline);
      reject(error);
    });
    if (data) req.write(data);
    req.end();
  });
}
