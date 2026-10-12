import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";

test("browser config creates a unique isolated fixture root and fixed loopback ports regardless of flags or inherited real-profile paths", () => {
  const roots: string[] = [];
  try {
    for (const flag of [undefined, "0", "1"]) {
      const env = {
        ...process.env,
        ONE01_DATA_DIR: resolve(".101"), // Only a string: this root is never read or started.
        ONE01_DEMO_HOST_PORT: "7443",
        ONE01_DEMO_UI_PORT: "5173",
        ONE01_DEMO_PLAYER_PORT: "4174",
        ONE01_DEMO_OPERATOR_PORT: "4175",
        ONE01_E2E_OPERATOR_URL: "https://192.0.2.1:7443",
        ONE01_ISOLATED_E2E: flag,
      };
      if (flag === undefined) delete env.ONE01_ISOLATED_E2E;
      const result = JSON.parse(
        execFileSync(
          process.execPath,
          [
            "--import",
            "tsx",
            "--input-type=module",
            "-e",
            "import config from './playwright.config.ts'; process.stdout.write(JSON.stringify({server:config.webServer,base:config.use.baseURL,operator:process.env.ONE01_E2E_OPERATOR_URL}));",
          ],
          { encoding: "utf8", env, timeout: 5000 },
        ),
      );
      expect(result.base).toBe("http://127.0.0.1:5273");
      expect(result.operator).toBe("http://127.0.0.1:4275");
      expect(result.server.command).toBe("npm run demo");
      expect(result.server.reuseExistingServer).toBe(false);
      expect(result.server.env).toEqual({
        ONE01_DATA_DIR: expect.any(String),
        ONE01_DEMO_HOST_PORT: "7543",
        ONE01_DEMO_PLAYER_PORT: "4274",
        ONE01_DEMO_OPERATOR_PORT: "4275",
        ONE01_DEMO_UI_PORT: "5273",
      });
      const root = result.server.env.ONE01_DATA_DIR as string;
      expect(root).not.toBe(env.ONE01_DATA_DIR);
      expect(dirname(root)).toBe(tmpdir());
      expect(basename(root)).toMatch(/^101-e2e-[^/\\]+$/);
      expect(roots).not.toContain(root);
      roots.push(root);
    }
  } finally {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  }
}, 20000);
