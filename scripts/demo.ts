import { spawn } from "node:child_process";
import { createHost } from "../host/server";
import { createPlayerServer } from "../host/player-server";
import { setupHost } from "../host/config";
setupHost();
await createHost("demo");
await createPlayerServer("Player", 4174, true);
await createPlayerServer("Bot Host", 4175);
const vite = spawn(
  process.execPath,
  ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1"],
  { stdio: "inherit" },
);
console.log("Player: http://127.0.0.1:5173 · Bot Host: http://127.0.0.1:4175");
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    vite.kill(signal);
    process.exit(0);
  });
