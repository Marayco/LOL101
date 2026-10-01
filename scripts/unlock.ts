import { unlockStoppedHost } from "../host/lock";
const mode = process.argv.includes("--live") ? "live" : "demo";
unlockStoppedHost(mode);
console.log(
  `Stopped ${mode} host lock released. An unfinished session still requires recovery in the Bot Host UI.`,
);
