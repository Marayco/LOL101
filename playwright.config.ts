import { defineConfig } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
// Browser fixtures always get their own journal/config/review data. Neither a
// missing flag, the string "0", nor a caller's data root can select the actual
// Host profile or reuse an existing practice/review service.
const fixtureRoot = mkdtempSync(join(tmpdir(), "101-e2e-"));
const uiPort = 5273;
process.env.ONE01_E2E_OPERATOR_URL = "http://127.0.0.1:4275";
export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  workers: 1,
  timeout: 60000,
  use: {
    baseURL: `http://127.0.0.1:${uiPort}`,
    viewport: { width: 1440, height: 1000 },
  },
  webServer: {
    command: "npm run demo",
    url: `http://127.0.0.1:${uiPort}`,
    reuseExistingServer: false,
    env: {
      ONE01_DATA_DIR: fixtureRoot,
      ONE01_DEMO_HOST_PORT: "7543",
      ONE01_DEMO_PLAYER_PORT: "4274",
      ONE01_DEMO_OPERATOR_PORT: "4275",
      ONE01_DEMO_UI_PORT: "5273",
    },
  },
  reporter: "list",
});
