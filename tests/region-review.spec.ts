import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { selectedRegionReview } from "../shared/region-review";
import { verificationBundleSchema } from "../shared/verification";
test.use({ deviceScaleFactor: 2 });
test("neutral regional review survives draft reload, zoom, explicit skip, lock and backup", async ({
  page,
}, testInfo) => {
  const source = verificationBundleSchema.parse(
    JSON.parse(await readFile("tests/fixtures/verification.json", "utf8")),
  );
  const multi = await readFile("tests/fixtures/regional-multi-minion.png");
  const hash = createHash("sha256").update(multi).digest("hex");
  source.frames[0].image = `data:image/png;base64,${multi.toString("base64")}`;
  source.frames[0].provenance.imageSha256 = hash;
  source.frames[0].provenance.sourceSha256 = hash;
  const bundle = selectedRegionReview(source, {
    id: "regional-browser-fixture",
    title: "Selected regions",
    createdAt: "2026-10-05T12:20:00.000Z",
    frames: [
      {
        frame: source.frames[0].id,
        regionReview: {
          schema: 1,
          coordinateSpace: "normalized_original_image",
          coverage: "partial_candidates",
          imageSha256: source.frames[0].provenance.imageSha256,
          regions: [
            {
              id: "candidate-1",
              x: 0.2,
              y: 0.3,
              width: 0.1,
              height: 0.1,
              selectionReason: "count_disagreement",
            },
            {
              id: "candidate-2",
              x: 0.5,
              y: 0.5,
              width: 0.1,
              height: 0.1,
              selectionReason: "unresolved_candidate",
            },
          ],
        },
      },
    ],
  });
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
    .locator(".verify-recovery")
    .evaluate((e: HTMLDetailsElement) => (e.open = true));
  await page.getByLabel("Import review JSON", { exact: true }).setInputFiles({
    name: "region.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(bundle)),
  });
  await expect(
    page.getByRole("group", { name: "Region 1", exact: true }),
  ).toBeVisible();
  await page
    .locator(".verify-recovery")
    .evaluate((e: HTMLDetailsElement) => (e.open = false));
  await expect(
    page.getByText("Visible minions in this image", { exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(".verify-point-controls")).toHaveCount(0);
  await expect(page.locator(".verify-comparison")).toHaveCount(0);
  const save = page.getByRole("button", {
    name: "Save & complete batch",
    exact: true,
  });
  await expect(save).toBeDisabled();
  const buttons = page
    .getByRole("group", { name: "Region 1", exact: true })
    .getByRole("button");
  async function contrast() {
    const ratios = await buttons.evaluateAll((nodes) => {
      const luminance = (color: string) => {
        const channels = color
          .match(/[\d.]+/g)!
          .slice(0, 3)
          .map(Number)
          .map((v) => {
            const c = v / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
        return (
          channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
        );
      };
      return nodes.map((node) => {
        const css = getComputedStyle(node),
          a = luminance(css.color),
          b = luminance(css.backgroundColor);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
    });
    expect(ratios).toHaveLength(5);
    for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5);
  }
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await contrast();
    await buttons.first().hover();
    await contrast();
    await page
      .locator(".verify-region-answers")
      .first()
      .screenshot({
        path: testInfo.outputPath(`regional-options-${colorScheme}.png`),
      });
  }
  const box = page.locator('[data-region-id="candidate-1"] rect'),
    image = page.locator(".verify-point-image img");
  async function aligned() {
    const b = (await box.boundingBox())!,
      i = (await image.boundingBox())!;
    // Browser hit bounds include half the fixed 2px neutral stroke on each side.
    expect(Math.abs(b.x - i.x - i.width * 0.2)).toBeLessThan(1.1);
    expect(Math.abs(b.y - i.y - i.height * 0.3)).toBeLessThan(1.1);
    expect(Math.abs(b.width - i.width * 0.1)).toBeLessThan(2.1);
    const marker = (await page
      .locator('[data-region-id="candidate-1"] circle')
      .boundingBox())!;
    expect(
      Math.abs(marker.x + marker.width / 2 - i.x - i.width * 0.25),
    ).toBeLessThan(1.1);
    expect(
      Math.abs(marker.y + marker.height / 2 - i.y - i.height * 0.3),
    ).toBeLessThan(1.1);
    await expect(
      page.locator('[data-region-id="candidate-1"]'),
    ).toHaveAttribute("data-active", "true");
    await expect(
      page.locator('[data-region-id="candidate-2"] path'),
    ).toHaveCount(0);
    await expect(page.locator(".verify-region-overlay")).toHaveAttribute(
      "data-image-sha256",
      hash,
    );
  }
  await aligned();
  const viewport = page.locator(".verify-image-viewport");
  await viewport.scrollIntoViewIfNeeded();
  const r = (await image.boundingBox())!,
    cursor = { x: r.x + r.width * 0.65, y: r.y + r.height * 0.65 };
  const pageBefore = await page.evaluate(() => window.scrollY);
  await page.mouse.move(cursor.x, cursor.y);
  await page.mouse.wheel(0, -700);
  await expect(page.locator(".verify-zoom-controls")).toContainText("201%");
  const zoomed = (await image.boundingBox())!;
  expect(Math.abs(zoomed.x + zoomed.width * 0.65 - cursor.x)).toBeLessThan(1.1);
  expect(Math.abs(zoomed.y + zoomed.height * 0.65 - cursor.y)).toBeLessThan(
    1.1,
  );
  expect(await page.evaluate(() => window.scrollY)).toBe(pageBefore);
  const prior = await viewport.evaluate((e) => e.scrollLeft);
  await page.mouse.down();
  await page.mouse.move(cursor.x - 50, cursor.y - 30, { steps: 5 });
  await page.mouse.up();
  expect(await viewport.evaluate((e) => e.scrollLeft)).toBeGreaterThan(prior);
  await expect(
    page.getByRole("button", { name: "Zoom in", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Pan image", exact: true }),
  ).toHaveCount(0);
  await aligned();
  await page.getByRole("button", { name: "Fit image", exact: true }).click();
  await expect(
    page.getByText(/several minions in the box is fine/i),
  ).toBeVisible();
  await expect(image).toHaveCSS("cursor", "default");
  await page.screenshot({
    path: testInfo.outputPath("focused-regional-target.png"),
    fullPage: true,
  });
  await page
    .getByRole("group", { name: "Region 1", exact: true })
    .getByRole("button", { name: "Enemy minion", exact: true })
    .click();
  await contrast();
  await buttons.nth(1).hover();
  await contrast();
  await buttons.nth(1).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(buttons.nth(1)).toBeFocused();
  await expect(buttons.nth(1)).toHaveCSS("outline-style", "solid");
  await page
    .locator(".verify-region-answers")
    .first()
    .screenshot({ path: testInfo.outputPath("regional-options-selected.png") });
  await page
    .locator(".verify-region-answers")
    .first()
    .evaluate(
      (e) => ((e.closest("fieldset") as HTMLFieldSetElement).disabled = true),
    );
  await expect(buttons.first()).toBeDisabled();
  await contrast();
  await page
    .locator(".verify-region-answers")
    .first()
    .evaluate(
      (e) => ((e.closest("fieldset") as HTMLFieldSetElement).disabled = false),
    );
  await expect(save).toBeDisabled();
  await page
    .locator(".verify-recovery")
    .evaluate((e: HTMLDetailsElement) => (e.open = true));
  const partialDownload = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Export backup", exact: true })
    .click();
  const partial = verificationBundleSchema.parse(
    JSON.parse(await readFile((await (await partialDownload).path())!, "utf8")),
  );
  expect(partial.annotations[0].labels.regionAnswers).toEqual([
    { regionId: "candidate-1", classification: "enemy_minion" },
  ]);
  await page
    .locator(".verify-recovery")
    .evaluate((e: HTMLDetailsElement) => (e.open = false));
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await page
    .getByRole("button", { name: "Target 1 · Answered", exact: true })
    .click();
  await expect(
    page
      .getByRole("group", { name: "Region 1", exact: true })
      .getByRole("button", {
        name: "Enemy minion",
        exact: true,
      }),
  ).toHaveAttribute("aria-pressed", "true");
  await page
    .getByRole("button", { name: "Target 2 · Unanswered", exact: true })
    .click();
  await expect(
    page.getByRole("group", { name: "Region 1", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.locator('[data-region-id="candidate-2"] circle'),
  ).toHaveCount(1);
  await expect(page.locator('[data-region-id="candidate-1"] path')).toHaveCount(
    0,
  );
  await page
    .getByRole("group", { name: "Region 2", exact: true })
    .getByRole("button", { name: "Skip this region", exact: true })
    .click();
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText(/Batch completed/)).toBeVisible();
  await page
    .locator(".verify-recovery")
    .evaluate((e: HTMLDetailsElement) => (e.open = true));
  await page.getByLabel("Backup batch").selectOption(bundle.id);
  const wait = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Export backup", exact: true })
    .click();
  const saved = verificationBundleSchema.parse(
    JSON.parse(await readFile((await (await wait).path())!, "utf8")),
  );
  expect(saved.frames[0].regionReview).toEqual(bundle.frames[0].regionReview);
  expect(saved.annotations[0].labels.regionAnswers).toEqual([
    { regionId: "candidate-1", classification: "enemy_minion" },
    { regionId: "candidate-2", classification: "skipped" },
  ]);
  expect(saved.annotations[0].labels.minions.ally.value).toBeNull();
  expect(saved.annotations[0].labels.minions.unassigned.value).toBeNull();
  expect(saved.annotations[0].labels.localization).toBeUndefined();
});
