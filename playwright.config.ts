import { defineConfig } from "@playwright/test";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
const isolated = Boolean(process.env.ONE01_ISOLATED_E2E);
const uiPort = isolated ? 5273 : 5173;
if (isolated) process.env.ONE01_E2E_OPERATOR_URL = "http://127.0.0.1:4275";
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
    reuseExistingServer: !isolated,
    ...(isolated
      ? {
          env: {
            ONE01_DATA_DIR: resolve(join(tmpdir(), `101-e2e-${process.pid}`)),
            ONE01_DEMO_HOST_PORT: "7543",
            ONE01_DEMO_PLAYER_PORT: "4274",
            ONE01_DEMO_OPERATOR_PORT: "4275",
            ONE01_DEMO_UI_PORT: "5273",
          },
        }
      : {}),
  },
  reporter: "list",
});
