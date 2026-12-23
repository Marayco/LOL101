import { createPlayerServer } from "../host/player-server";
const args = process.argv.slice(2);
const role = args.includes("--operator") ? "Bot Host" : "Player";
const port = role === "Player" ? 4174 : 4175;
const { server } = await createPlayerServer(
  role,
  port,
  false,
  args.includes("--url") ? args[args.indexOf("--url") + 1] : undefined,
);
console.log(`101 ${role} · http://127.0.0.1:${port}`);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => server.close(() => process.exit(0)));
