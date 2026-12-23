import { unlockStoppedHost } from "../host/lock";
unlockStoppedHost();
console.log(
  "Stopped host lock released. An unfinished session still requires recovery in the Bot Host.",
);
