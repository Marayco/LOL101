import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
  chmodSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { randomBytes, randomUUID, X509Certificate } from "node:crypto";
import { networkInterfaces } from "node:os";
import { execFileSync } from "node:child_process";
import { hostUrl, localAddress, type Pairing } from "./security";
export const localRoot = resolve(process.env.ONE01_DATA_DIR ?? ".101");
export interface HostConfig {
  hostId: string;
  playerToken: string;
  operatorToken: string;
  certFile: string;
  keyFile: string;
}
export function writePrivate(path: string, data: unknown) {
  mkdirSync(resolve(path, ".."), { recursive: true, mode: 0o700 });
  const temp = path + ".tmp";
  writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
  renameSync(temp, path);
}
/** Git for Windows ships OpenSSL but does not put it on PATH. */
function runOpenssl(args: string[]) {
  const programs = [
    "openssl",
    ...(process.platform === "win32"
      ? ["usr", "mingw64"].map((dir) =>
          join(
            process.env.ProgramFiles ?? "C:\\Program Files",
            "Git",
            dir,
            "bin",
            "openssl.exe",
          ),
        )
      : []),
  ];
  for (const program of programs)
    try {
      execFileSync(program, args, { stdio: "ignore" });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  throw new Error(
    "OpenSSL was not found. Install it and make sure `openssl` is on PATH.",
  );
}
export function setupHost(rotate = false): HostConfig {
  const dir = join(localRoot, "host");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "config.json");
  if (!rotate && existsSync(file))
    return JSON.parse(readFileSync(file, "utf8"));
  const addresses = [
    "127.0.0.1",
    ...Object.values(networkInterfaces())
      .flat()
      .filter((a) => a?.family === "IPv4" && localAddress(a.address))
      .map((a) => a!.address),
  ];
  const certFile = join(dir, "host.pem"),
    keyFile = join(dir, "host-key.pem");
  runOpenssl([
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-sha256",
    "-days",
    "365",
    "-subj",
    "/CN=101 Bot Host",
    "-addext",
    `subjectAltName=DNS:localhost,${[...new Set(addresses)].map((ip) => "IP:" + ip).join(",")}`,
    "-keyout",
    keyFile,
    "-out",
    certFile,
  ]);
  const config = {
    hostId: randomUUID(),
    playerToken: randomBytes(32).toString("hex"),
    operatorToken: randomBytes(32).toString("hex"),
    certFile,
    keyFile,
  };
  // Private key permissions are tightened regardless of the shell's umask.
  chmodSync(keyFile, 0o600);
  writePrivate(file, config);
  return config;
}
export function makePairing(
  url = "https://127.0.0.1:7443",
  operator = false,
): Pairing {
  const c = setupHost();
  const certificate = readFileSync(c.certFile, "utf8");
  return {
    version: 1,
    url: hostUrl(url),
    token: operator ? c.operatorToken : c.playerToken,
    certificate,
    fingerprint: new X509Certificate(certificate).fingerprint256
      .replaceAll(":", "")
      .toLowerCase(),
  };
}
