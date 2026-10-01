import { createHost } from "../host/server";
const args = process.argv.slice(2);
const mode = args.includes("--live") ? "live" : "demo";
const listen = args.includes("--listen")
  ? args[args.indexOf("--listen") + 1]
  : "127.0.0.1";
const { server } = await createHost(mode, listen);
console.log(
  `101 Bot Host (${mode}) · https://${listen}:7443\nPlayer pairing: npm run host:pair -- --url https://${listen}:7443`,
);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => server.close(() => process.exit(0)));
