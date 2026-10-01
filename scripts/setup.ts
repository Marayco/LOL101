import { setupHost } from "../host/config";
setupHost(process.argv.includes("--rotate"));
console.log(
  "Host certificate and scoped pairing credentials saved locally in .101/host.",
);
