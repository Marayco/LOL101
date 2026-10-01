import { createPlayerServer } from "../host/player-server";
import { windowsPlayerLeague } from "../host/player-league";
import { resolve } from "node:path";
const role = process.argv.includes("--operator") ? "Bot Host" : "Player";
const port = role === "Player" ? 4174 : 4175;
const { server } = await createPlayerServer(
  role,
  port,
  process.argv.includes("--demo"),
  process.argv.includes("--url")
    ? process.argv[process.argv.indexOf("--url") + 1]
    : undefined,
  {
    playerLeague:
      process.platform === "win32" && role === "Player"
        ? windowsPlayerLeague(resolve("host/certs/riotgames.pem"))
        : undefined,
  },
);
console.log(`101 ${role} · http://127.0.0.1:${port}`);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => server.close(() => process.exit(0)));
