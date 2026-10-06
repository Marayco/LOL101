import { test, expect, type Page, type Locator } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { selectedRegionReview } from "../shared/region-review";
import {
  annotate,
  unknownLabels,
  verificationBundleSchema,
  type VerificationBundle,
} from "../shared/verification";

test.use({ deviceScaleFactor: 2 });
async function importReview(page: Page, bundle: VerificationBundle) {
  await page
    .locator(".verify-recovery")
    .evaluate((e: HTMLDetailsElement) => (e.open = true));
  await page.getByLabel("Import review JSON", { exact: true }).setInputFiles({
    name: "regional-details.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(bundle)),
  });
  await expect(
    page.getByRole("group", { name: "Choose review target", exact: true }),
  ).toBeVisible();
  await page
    .locator(".verify-recovery")
    .evaluate((e: HTMLDetailsElement) => (e.open = false));
}
async function exportBackup(page: Page, id: string) {
  await page
    .locator(".verify-recovery")
    .evaluate((e: HTMLDetailsElement) => (e.open = true));
  const selection = page.getByLabel("Backup batch");
  if ((await selection.inputValue()) !== id) await selection.selectOption(id);
  await expect(selection).toHaveValue(id);
  const wait = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Export backup", exact: true })
    .click();
  const bundle = verificationBundleSchema.parse(
    JSON.parse(await readFile((await (await wait).path())!, "utf8")),
  );
  await page
    .locator(".verify-recovery")
    .evaluate((e: HTMLDetailsElement) => (e.open = false));
  return bundle;
}
async function readable(buttons: Locator) {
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
      return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    return nodes.map((node) => {
      const css = getComputedStyle(node),
        a = luminance(css.color),
        b = luminance(css.backgroundColor);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    });
  });
  for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5);
}

test("focused details preserve generic history and round-trip draft, partial import, save and locked ZIP", async ({
  page,
}, testInfo) => {
  const source = verificationBundleSchema.parse(
    JSON.parse(await readFile("tests/fixtures/verification.json", "utf8")),
  );
  let original = selectedRegionReview(source, {
    id: "regional-details-browser-fixture",
    title: "Optional target details",
    createdAt: "2026-10-06T04:00:00.000Z",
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
              selectionReason: "unresolved_candidate",
            },
            {
              id: "candidate-2",
              x: 0.5,
              y: 0.5,
              width: 0.1,
              height: 0.1,
              selectionReason: "unresolved_candidate",
            },
            {
              id: "candidate-3",
              x: 0.65,
              y: 0.3,
              width: 0.1,
              height: 0.1,
              selectionReason: "count_disagreement",
            },
          ],
        },
      },
    ],
  });
  original = annotate(
    original,
    original.frames[0].id,
    {
      ...unknownLabels(),
      regionAnswers: [
        { regionId: "candidate-3", classification: "enemy_minion" },
      ],
    },
    "2026-10-06T04:01:00.000Z",
  );
  await page.addInitScript(() => {
    (window as any).desktop101 = {
      platform: "win32",
      status: async () => ({ version: "test", phase: "idle" }),
      subscribe: () => () => {},
    };
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await importReview(page, original);
  const primary = page.getByRole("group", { name: "Region 1", exact: true });
  const details = page.getByRole("group", {
    name: "Target 1 optional detail",
    exact: true,
  });
  const save = page.getByRole("button", {
    name: "Save & complete batch",
    exact: true,
  });
  await expect(details).toHaveCount(0);
  await primary
    .getByRole("button", { name: "Not a minion", exact: true })
    .click();
  await expect(details).toBeVisible();
  await expect(details.getByRole("button")).toHaveText([
    "Garen",
    "Vex",
    "Turret / building",
    "Spell effect / projectile",
    "Empty ground",
    "Keep general answer",
  ]);
  await expect(
    details.getByRole("button", { name: "Keep general answer", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  for (const label of [
    "Garen",
    "Vex",
    "Turret / building",
    "Spell effect / projectile",
    "Empty ground",
  ])
    await details.getByRole("button", { name: label, exact: true }).click();
  await details.getByRole("button", { name: "Garen", exact: true }).click();
  await primary
    .getByRole("button", { name: "Not a minion", exact: true })
    .click();
  await expect(
    details.getByRole("button", { name: "Garen", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await readable(details.getByRole("button"));
    await details.getByRole("button", { name: "Garen", exact: true }).hover();
    await readable(details.getByRole("button"));
    await page.locator(".verify-layout").screenshot({
      path: testInfo.outputPath(`not-minion-details-${colorScheme}.png`),
    });
  }
  await details
    .getByRole("button", { name: "Keep general answer", exact: true })
    .click();
  await expect(
    details.getByRole("button", { name: "Garen", exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
  await details.getByRole("button", { name: "Garen", exact: true }).click();
  await primary
    .getByRole("button", { name: "Obscured / multiple / unsure", exact: true })
    .click();
  await expect(
    details.getByRole("button", { name: "Garen", exact: true }),
  ).toHaveCount(0);
  await expect(
    details.getByRole("button", { name: "Keep general answer", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await details
    .getByRole("button", { name: "Target covered", exact: true })
    .click();
  await primary
    .getByRole("button", { name: "Obscured / multiple / unsure", exact: true })
    .click();
  await expect(
    details.getByRole("button", { name: "Target covered", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await primary
    .getByRole("button", { name: "Not a minion", exact: true })
    .click();
  await expect(
    details.getByRole("button", { name: "Keep general answer", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await details.getByRole("button", { name: "Garen", exact: true }).click();
  await expect(save).toBeDisabled();
  const partial = await exportBackup(page, original.id);
  expect(partial.annotations[0]).toEqual(original.annotations[0]);
  expect(partial.annotations.at(-1)!.labels.regionAnswers).toEqual([
    { regionId: "candidate-3", classification: "enemy_minion" },
    { regionId: "candidate-1", classification: "not_minion", detail: "garen" },
  ]);
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await page
    .getByRole("button", { name: "Target 1 · Answered", exact: true })
    .click();
  await expect(
    details.getByRole("button", { name: "Garen", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  // Import is intentionally disabled during unsaved work. The exported partial
  // backup is durable, so discard only this synthetic draft before restoring it.
  await page
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
  await importReview(page, partial);
  await page
    .getByRole("button", { name: "Target 2 · Unanswered", exact: true })
    .click();
  const second = page.getByRole("group", {
    name: "Target 2 optional detail",
    exact: true,
  });
  await page
    .getByRole("group", { name: "Region 2", exact: true })
    .getByRole("button", { name: "Obscured / multiple / unsure", exact: true })
    .click();
  await expect(second.getByRole("button")).toHaveText([
    "Target covered",
    "Several objects at marker",
    "Minion team unclear",
    "Too small / blurry",
    "Keep general answer",
  ]);
  // The generic unsure answer is complete; adding a reason is optional.
  await expect(save).toBeEnabled();
  for (const label of [
    "Target covered",
    "Several objects at marker",
    "Minion team unclear",
    "Too small / blurry",
  ])
    await second.getByRole("button", { name: label, exact: true }).click();
  await second
    .getByRole("button", { name: "Several objects at marker", exact: true })
    .click();
  await readable(second.getByRole("button"));
  await page
    .locator(".verify-layout")
    .screenshot({ path: testInfo.outputPath("unsure-details.png") });
  await page
    .getByRole("button", { name: "Target 3 · Answered", exact: true })
    .click();
  await expect(
    page
      .getByRole("group", { name: "Target 3 optional detail", exact: true })
      .getByRole("button", { name: "Keep general answer", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page
      .getByRole("group", { name: "Region 3", exact: true })
      .getByRole("button", { name: "Enemy minion", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page
    .getByRole("button", { name: "Target 1 · Answered", exact: true })
    .click();
  await expect(
    details.getByRole("button", { name: "Garen", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await page
    .getByRole("button", { name: "Target 2 · Answered", exact: true })
    .click();
  await expect(
    second.getByRole("button", {
      name: "Several objects at marker",
      exact: true,
    }),
  ).toHaveAttribute("aria-pressed", "true");
  await save.click();
  await expect(page.getByText(/Batch completed/)).toBeVisible();
  const completed = await exportBackup(page, original.id);
  expect(completed.frames).toEqual(original.frames);
  expect(completed.annotations[0]).toEqual(original.annotations[0]);
  const answers = completed.annotations.at(-1)!.labels.regionAnswers!;
  expect(answers).toEqual([
    { regionId: "candidate-3", classification: "enemy_minion" },
    { regionId: "candidate-1", classification: "not_minion", detail: "garen" },
    {
      regionId: "candidate-2",
      classification: "obscured_multiple_unsure",
      detail: "multiple_at_marker",
    },
  ]);
  expect(completed.annotations.at(-1)!.labels.minions).toEqual(
    unknownLabels().minions,
  );
  expect(completed.annotations.at(-1)!.labels.localization).toBeUndefined();
  const history = page.getByLabel(`Completed batch ${original.id}`, {
    exact: true,
  });
  const zipWait = page.waitForEvent("download");
  await history
    .getByRole("button", { name: "Export completed ZIP", exact: true })
    .click();
  const zip = await readFile((await (await zipWait).path())!);
  expect(zip.readUInt32LE(0)).toBe(0x04034b50);
  const nameLength = zip.readUInt16LE(26),
    start = 30 + nameLength + zip.readUInt16LE(28);
  expect(zip.subarray(30, 30 + nameLength).toString()).toBe(
    "completed-review.json",
  );
  const manifest = JSON.parse(
    zip.subarray(start, start + zip.readUInt32LE(18)).toString(),
  );
  expect(manifest.annotations).toEqual(completed.annotations);
  expect(manifest.frames[0].provenance).toEqual(original.frames[0].provenance);
  expect(manifest.frames[0].regionReview).toEqual(
    original.frames[0].regionReview,
  );
  await history
    .getByRole("button", { name: "View saved frames", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Target 1 · Answered", exact: true })
    .click();
  await expect(
    details.getByRole("button", { name: "Garen", exact: true }),
  ).toBeDisabled();
  await expect(
    details.getByRole("button", { name: "Garen", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    details.getByRole("button", { name: "Keep general answer", exact: true }),
  ).toBeDisabled();
  await readable(details.getByRole("button"));
  await page
    .getByRole("button", { name: "Target 2 · Answered", exact: true })
    .click();
  await expect(
    second.getByRole("button", {
      name: "Several objects at marker",
      exact: true,
    }),
  ).toBeDisabled();
  await expect(
    second.getByRole("button", {
      name: "Several objects at marker",
      exact: true,
    }),
  ).toHaveAttribute("aria-pressed", "true");
  await page
    .getByRole("button", { name: "Target 3 · Answered", exact: true })
    .click();
  await expect(
    page
      .getByRole("group", { name: "Target 3 optional detail", exact: true })
      .getByRole("button", { name: "Keep general answer", exact: true }),
  ).toBeDisabled();
  await expect(
    page
      .getByRole("group", { name: "Region 3", exact: true })
      .getByRole("button", { name: "Enemy minion", exact: true }),
  ).toBeDisabled();
  await page.setViewportSize({ width: 880, height: 481 });
  await page
    .getByRole("button", { name: "Target 1 · Answered", exact: true })
    .click();
  await details
    .getByRole("button", { name: "Keep general answer", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(
    details.getByRole("button", { name: "Keep general answer", exact: true }),
  ).toBeInViewport();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
  await page.screenshot({
    path: testInfo.outputPath("locked-details-compact.png"),
    fullPage: true,
  });
});

test("optional minion subtype calibration keeps generic answers and round-trips corrected teams, drafts and locked history", async ({
  page,
}, testInfo) => {
  const source = verificationBundleSchema.parse(
    JSON.parse(await readFile("tests/fixtures/verification.json", "utf8")),
  );
  const frame = source.frames[0];
  const bundle = selectedRegionReview(source, {
    id: "regional-minion-types-browser-fixture",
    title: "Pointed minion types",
    createdAt: "2026-10-06T06:00:00.000Z",
    frames: [
      {
        frame: frame.id,
        regionReview: {
          schema: 1,
          coverage: "partial_candidates",
          coordinateSpace: "normalized_original_image",
          imageSha256: frame.provenance.imageSha256,
          regions: [
            {
              id: "candidate-1",
              x: 0.2,
              y: 0.3,
              width: 0.1,
              height: 0.1,
              selectionReason: "unresolved_candidate",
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
  await page.goto("/");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await importReview(page, bundle);
  const primary = page.getByRole("group", { name: "Region 1", exact: true });
  const details = page.getByRole("group", {
    name: "Target 1 optional detail",
    exact: true,
  });
  await primary
    .getByRole("button", { name: "Enemy minion", exact: true })
    .click();
  await expect(details.getByRole("button")).toHaveText([
    "Caster minion",
    "Melee minion (normal)",
    "Cannon / siege minion",
    "Minion type unclear",
    "Keep general answer",
  ]);
  for (const label of [
    "Caster minion",
    "Melee minion (normal)",
    "Cannon / siege minion",
    "Minion type unclear",
  ])
    await details.getByRole("button", { name: label, exact: true }).click();
  await details
    .getByRole("button", { name: "Caster minion", exact: true })
    .click();
  await primary
    .getByRole("button", { name: "Friendly minion", exact: true })
    .click();
  await expect(
    details.getByRole("button", { name: "Caster minion", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await readable(details.getByRole("button"));
  await page
    .locator(".verify-layout")
    .screenshot({ path: testInfo.outputPath("minion-type-choices.png") });
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await page
    .getByRole("button", { name: "Target 1 · Answered", exact: true })
    .click();
  await expect(
    details.getByRole("button", { name: "Caster minion", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await details
    .getByRole("button", { name: "Keep general answer", exact: true })
    .click();
  const generic = await exportBackup(page, bundle.id);
  expect(generic.annotations.at(-1)!.labels.regionAnswers).toEqual([
    { regionId: "candidate-1", classification: "friendly_minion" },
  ]);
  await details
    .getByRole("button", { name: "Melee minion (normal)", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Target 2 · Unanswered", exact: true })
    .click();
  await page
    .getByRole("group", { name: "Region 2", exact: true })
    .getByRole("button", { name: "Enemy minion", exact: true })
    .click();
  // A generic answer still completes the frame; no subtype is inferred.
  await page
    .getByRole("button", { name: "Save & complete batch", exact: true })
    .click();
  const completed = await exportBackup(page, bundle.id);
  expect(completed.annotations.at(-1)!.labels.regionAnswers).toEqual([
    {
      regionId: "candidate-1",
      classification: "friendly_minion",
      detail: "minion_melee",
    },
    { regionId: "candidate-2", classification: "enemy_minion" },
  ]);
  expect(completed.frames).toEqual(bundle.frames);
  const history = page.getByLabel(`Completed batch ${bundle.id}`, {
    exact: true,
  });
  await history
    .getByRole("button", { name: "View saved frames", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Target 1 · Answered", exact: true })
    .click();
  await expect(
    details.getByRole("button", { name: "Melee minion (normal)", exact: true }),
  ).toBeDisabled();
  await expect(
    details.getByRole("button", { name: "Melee minion (normal)", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.locator(".verify-layout").screenshot({
    path: testInfo.outputPath("minion-type-locked-history.png"),
  });
});
