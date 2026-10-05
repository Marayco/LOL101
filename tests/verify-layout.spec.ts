import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const raw = JSON.parse(
  await readFile(
    process.env.ONE01_NEW_REVIEW ?? "tests/fixtures/verification.json",
    "utf8",
  ),
);
const review = { ...raw, annotations: [] };
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).desktop101 = {
      platform: "win32",
      status: async () => ({ version: "test", phase: "idle" }),
      subscribe: () => () => {},
    };
  });
  const text = JSON.stringify(review),
    packetId = createHash("sha256").update(review.id).digest("hex");
  await page.route("**/api/verify/inbox", (r) =>
    r.fulfill({
      json: {
        state: "connected",
        reviews: [
          {
            packetId,
            reviewId: review.id,
            title: review.batch?.title ?? review.id,
            createdAt: "2026-10-04T20:00:00.000Z",
            frameCount: review.frames.length,
            bytes: Buffer.byteLength(text),
            sha256: createHash("sha256").update(text).digest("hex"),
          },
        ],
      },
    }),
  );
  await page.route(`**/api/verify/reviews/${packetId}`, (r) =>
    r.fulfill({ body: text, contentType: "application/json" }),
  );
});
for (const [width, height] of [
  [1440, 962],
  [1728, 1000],
  [1280, 720],
  [880, 650],
  [720, 481],
]) {
  test(`desktop queue and review remain reachable at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    for (const screen of ["Play 1v1s", "Verify"]) {
      await page.getByRole("button", { name: screen, exact: true }).click();
      if (screen === "Verify") {
        await page.getByRole("button", { name: "Start batch" }).click();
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
        const save = page.getByRole("button", {
          name: /^Save(?: & compare)?$/,
          exact: true,
        });
        await save.scrollIntoViewIfNeeded();
        await expect(save).toBeInViewport();
        await save.click();
        await expect(
          page.getByLabel("Original detection comparison"),
        ).toBeInViewport();
      }
      await page.screenshot({
        path: `.101/verify-batch-workflow/layout-${screen.replaceAll(" ", "-")}-${width}.png`,
      });
    }
  });
}
test("long notes, recording details and history identifiers scroll without horizontal clipping", async ({
  page,
}) => {
  await page.setViewportSize({ width: 880, height: 650 });
  await page.goto("/");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await page.getByRole("button", { name: "Start batch" }).click();
  await page.locator(".verify-notes>summary").click();
  await page.getByLabel("Review notes").fill("Long review note. ".repeat(110));
  await page.getByRole("button", { name: "Save & next", exact: true }).click();
  await expect(
    page.getByText(`Frame 2 of ${review.frames.length}`, { exact: true }),
  ).toBeVisible();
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
  await page.locator(".verify-notes>summary").click();
  await expect(page.getByLabel("Review notes")).toHaveValue(
    "Long review note. ".repeat(110),
  );
});
