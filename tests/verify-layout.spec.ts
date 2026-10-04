import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
const review = JSON.parse(
  await readFile(
    process.env.ONE01_REAL_REVIEW ?? "tests/fixtures/verification.json",
    "utf8",
  ),
);
test.beforeEach(async ({ page }) => {
  await page.route("**/api/verify/inbox", (route) =>
    route.fulfill({ json: { state: "offline", reviews: [] } }),
  );
  await page.addInitScript(() => {
    (window as any).desktop101 = {
      platform: "win32",
      status: async () => ({ version: "test", phase: "idle" }),
      subscribe: () => () => {},
    };
  });
});
for (const [width, height] of [
  [1440, 962],
  [1728, 1000],
  [1280, 720],
  [880, 650],
  [720, 481],
]) {
  test(`desktop content remains reachable at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    for (const screen of ["Play 1v1s", "Verify"]) {
      await page.getByRole("button", { name: screen, exact: true }).click();
      if (screen === "Verify") {
        await page
          .getByLabel("Import review JSON", { exact: true })
          .setInputFiles({
            name: "review.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify(review)),
          });
        await expect(
          page.getByLabel("Enemy minions count", { exact: true }),
        ).toBeVisible();
      }
      const size = await page.evaluate(() => {
        const d = document.documentElement,
          m = document.querySelector("main")!;
        return {
          document: d.scrollHeight - d.clientHeight,
          horizontal: d.scrollWidth - d.clientWidth,
          main: m.scrollHeight - m.clientHeight,
        };
      });
      expect(size.document).toBeLessThanOrEqual(1);
      expect(size.horizontal).toBeLessThanOrEqual(1);
      if (width >= 1440)
        expect(
          size.main,
          `${screen}: ${JSON.stringify(size)}`,
        ).toBeLessThanOrEqual(1);
      await page.locator("footer").scrollIntoViewIfNeeded();
      await expect(page.locator("footer")).toBeInViewport();
      if (screen === "Verify") {
        await page
          .getByRole("button", { name: "Check answers", exact: true })
          .scrollIntoViewIfNeeded();
        await expect(
          page.getByRole("button", { name: "Check answers", exact: true }),
        ).toBeInViewport();
        await page
          .getByRole("button", { name: "Check answers", exact: true })
          .click();
        await expect(
          page.getByLabel("Original detection comparison"),
        ).toBeInViewport();
      }
      await page.screenshot({
        path: `test-results/layout-${screen.replaceAll(" ", "-")}-${width}.png`,
      });
    }
  });
}

test("long review text and expanded details scroll accessibly without horizontal overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 880, height: 650 });
  await page.goto("/");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  const long = structuredClone(review);
  long.id = "a".repeat(100);
  long.batch = {
    id: long.id,
    title: "b".repeat(120),
    createdAt: "2026-10-04T20:00:00.000Z",
  };
  await page
    .getByLabel("Import review JSON", { exact: true })
    .setInputFiles({
      name: "long.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(long)),
    });
  await expect(
    page.getByLabel("Enemy minions count", { exact: true }),
  ).toBeVisible();
  await page.locator(".verify-inbox > summary").click();
  await page.locator(".verify-notes > summary").click();
  await page.getByLabel("Review notes").fill("Long review note. ".repeat(110));
  await page.getByRole("button", { name: "Save & Next", exact: true }).click();
  await expect(page.getByText("Frame 2 of 10", { exact: true })).toBeVisible();
  await page.getByText("Recording details", { exact: true }).click();
  await page.locator("footer").scrollIntoViewIfNeeded();
  await expect(page.locator("footer")).toBeInViewport();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(1);
  await page
    .getByRole("button", { name: "Previous frame", exact: true })
    .click();
  await expect(page.getByLabel("Review notes")).toHaveValue(
    "Long review note. ".repeat(110),
  );
});
