import { spawn } from "node:child_process";
import { createHost } from "../host/server";
import { createPlayerServer } from "../host/player-server";
import { setupHost } from "../host/config";
import { z } from "zod";
const port = (value: string | undefined, fallback: number) =>
  z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .parse(value ?? fallback);
const hostPort = port(process.env.ONE01_DEMO_HOST_PORT, 7443);
const playerPort = port(process.env.ONE01_DEMO_PLAYER_PORT, 4174);
const operatorPort = port(process.env.ONE01_DEMO_OPERATOR_PORT, 4175);
const uiPort = port(process.env.ONE01_DEMO_UI_PORT, 5173);
const hostUrl = `https://127.0.0.1:${hostPort}`;
setupHost();
await createHost("demo", "127.0.0.1", hostPort);
await createPlayerServer("Player", playerPort, true, hostUrl);
await createPlayerServer("Bot Host", operatorPort, false, hostUrl);
const vite = spawn(
  process.execPath,
  [
    "node_modules/vite/bin/vite.js",
    "--host",
    "127.0.0.1",
    "--port",
    String(uiPort),
    "--strictPort",
  ],
  { stdio: "inherit" },
);
console.log(
  `Player: http://127.0.0.1:${uiPort} · Bot Host: http://127.0.0.1:${operatorPort}`,
);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    vite.kill(signal);
    process.exit(0);
  });
