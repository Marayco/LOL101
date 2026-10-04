import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { verificationBundleSchema } from "../shared/verification";
test("Windows Verify reviews actual Mac frames, corrects, resumes and exports", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).desktop101 = {
      platform: "win32",
      status: async () => ({ version: "test", phase: "idle" }),
      subscribe: () => () => {},
    };
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await page
    .getByLabel("Import review JSON", { exact: true })
    .setInputFiles("tests/fixtures/verification.json");
  await expect(
    page.getByRole("heading", { name: "Verify.", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Frame 1 of 10", { exact: false })).toBeVisible();
  await expect(
    page.getByRole("img", { name: /Mac test synthetic-review-fixture/ }),
  ).toBeVisible();
  await expect(page.getByLabel("Q ability use").locator("option")).toHaveCount(
    2,
  );
  await page.getByLabel("enemy count certainty").selectOption("counted");
  await page.getByLabel("enemy minion count").fill("4");
  await page.getByLabel("enemy display color").selectOption("red");
  await page
    .getByLabel("Garen visible", { exact: true })
    .selectOption("visible");
  await expect(page.getByRole("button", { name: "Next frame" })).toBeDisabled();
  await page.getByRole("button", { name: "Save labels", exact: true }).click();
  await expect(
    page.getByText("Saved revision 1", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByLabel("enemy minion count")).toHaveValue("4");
  await page.getByLabel("enemy minion count").fill("3");
  await page.getByRole("button", { name: "Save labels", exact: true }).click();
  await expect(
    page.getByText("Saved revision 2", { exact: true }),
  ).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export portable review" }).click();
  const file = await download;
  const bundle = verificationBundleSchema.parse(
    JSON.parse(await readFile((await file.path())!, "utf8")),
  );
  expect(bundle.annotations).toHaveLength(2);
  expect(bundle.annotations[0].labels.minions.enemy.value).toBe(4);
  expect(bundle.annotations[1].labels.minions.enemy.value).toBe(3);
  expect(bundle.frames[0].predictions?.ready).toBe(false);
  await page.getByRole("button", { name: "Next frame" }).click();
  await page.getByRole("button", { name: "Next frame" }).click();
  await page.getByRole("button", { name: "Next frame" }).click();
  await page.getByRole("button", { name: "Next frame" }).click();
  await expect(page.getByLabel("Sampled gameplay clip")).toBeVisible();
  await expect(page.getByLabel("Q ability use").locator("option")).toHaveCount(
    4,
  );
  await page.screenshot({
    path: "test-results/verify-ui.png",
    fullPage: true,
  });
  await page.getByLabel("Import review JSON", { exact: true }).setInputFiles({
    name: "portable.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(bundle)),
  });
  await expect(page.getByText("Frame 1 of 10", { exact: false })).toBeVisible();
  await expect(page.getByLabel("enemy minion count")).toHaveValue("3");
});

test("Mac gateway serves the review and decodes clips under production CSP", async ({
  page,
}) => {
  const violations: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error" && msg.text().includes("Content Security"))
      violations.push(msg.text());
  });
  await page.goto(
    `http://127.0.0.1:${process.env.ONE01_ISOLATED_E2E ? 4274 : 4174}/`,
  );
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await page
    .getByLabel("Import review JSON", { exact: true })
    .setInputFiles("tests/fixtures/verification.json");
  await expect(page.getByText("Frame 1 of 10", { exact: false })).toBeVisible();
  for (let i = 0; i < 4; i++)
    await page.getByRole("button", { name: "Next frame" }).click();
  const clip = page.getByLabel("Sampled gameplay clip");
  await expect
    .poll(() => clip.evaluate((v: HTMLVideoElement) => v.readyState))
    .toBeGreaterThanOrEqual(1);
  expect(violations).toEqual([]);
});
