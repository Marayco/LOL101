import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { selectedRegionReview } from "../shared/region-review";
import { verificationBundleSchema } from "../shared/verification";
test.use({ deviceScaleFactor: 2 });
test("neutral regional review survives draft reload, zoom, explicit skip, lock and backup", async ({
  page,
}) => {
  const source = verificationBundleSchema.parse(
    JSON.parse(await readFile("tests/fixtures/verification.json", "utf8")),
  );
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
  const box = page.locator('[data-region-id="candidate-1"] rect'),
    image = page.locator(".verify-point-image img");
  async function aligned() {
    const b = (await box.boundingBox())!,
      i = (await image.boundingBox())!;
    // Browser hit bounds include half the fixed 2px neutral stroke on each side.
    expect(Math.abs(b.x - i.x - i.width * 0.2)).toBeLessThan(1.1);
    expect(Math.abs(b.y - i.y - i.height * 0.3)).toBeLessThan(1.1);
    expect(Math.abs(b.width - i.width * 0.1)).toBeLessThan(2.1);
  }
  await aligned();
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await aligned();
  await page.getByRole("button", { name: "Fit image", exact: true }).click();
  await page
    .getByRole("group", { name: "Region 1", exact: true })
    .getByRole("button", { name: "Obscured / multiple / unsure", exact: true })
    .click();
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
    { regionId: "candidate-1", classification: "obscured_multiple_unsure" },
  ]);
  await page
    .locator(".verify-recovery")
    .evaluate((e: HTMLDetailsElement) => (e.open = false));
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(
    page
      .getByRole("group", { name: "Region 1", exact: true })
      .getByRole("button", {
        name: "Obscured / multiple / unsure",
        exact: true,
      }),
  ).toHaveAttribute("aria-pressed", "true");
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
    { regionId: "candidate-1", classification: "obscured_multiple_unsure" },
    { regionId: "candidate-2", classification: "skipped" },
  ]);
  expect(saved.annotations[0].labels.minions.ally.value).toBeNull();
  expect(saved.annotations[0].labels.minions.unassigned.value).toBeNull();
  expect(saved.annotations[0].labels.localization).toBeUndefined();
});
