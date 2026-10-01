import { makePairing } from "../host/config";
const args = process.argv.slice(2);
const url = args.includes("--url")
  ? args[args.indexOf("--url") + 1]
  : "https://127.0.0.1:7443";
console.log(
  "101pair-" +
    Buffer.from(JSON.stringify(makePairing(url))).toString("base64url"),
);
