import { createPlayerServer } from "../host/player-server";
const role = process.argv.includes("--operator") ? "Bot Host" : "Player";
const port = role === "Player" ? 4174 : 4175;
const { server } = await createPlayerServer(
  role,
  port,
  process.argv.includes("--demo"),
  process.argv.includes("--url")
    ? process.argv[process.argv.indexOf("--url") + 1]
    : undefined,
);
console.log(`101 ${role} · http://127.0.0.1:${port}`);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => server.close(() => process.exit(0)));
