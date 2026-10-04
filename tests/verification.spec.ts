import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import {
  verificationBundleSchema,
  hasReviewedAbilityAnswer,
  annotate,
  unknownLabels,
} from "../shared/verification";
const fixture = JSON.parse(
  await readFile("tests/fixtures/verification.json", "utf8"),
);
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).desktop101 = {
      platform: "win32",
      status: async () => ({ version: "test", phase: "idle" }),
      subscribe: () => () => {},
    };
  });
});
async function menu(page: Page) {
  await page.locator(".verify-inbox").evaluate((e: HTMLDetailsElement) => {
    e.open = true;
  });
}
async function open(page: Page, value = fixture) {
  await page.goto("/");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await menu(page);
  await page.getByLabel("Import review JSON", { exact: true }).setInputFiles({
    name: "review.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(value)),
  });
  await expect(
    page.getByText(`Frame 1 of ${value.frames.length}`, { exact: true }),
  ).toBeVisible();
}
async function exported(page: Page) {
  const wait = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Export review", exact: true })
    .first()
    .click();
  return verificationBundleSchema.parse(
    JSON.parse(await readFile((await (await wait).path())!, "utf8")),
  );
}
test("simple counts save before compare, survive reload, correct and roundtrip", async ({
  page,
}) => {
  const b = structuredClone(fixture),
    f = b.frames[0];
  f.predictions = {
    original: {
      kind: "original_recorded_prediction",
      session: f.provenance.session,
      frameId: f.provenance.frameId,
      captureMonotonic: f.provenance.captureMonotonic,
      imageSha256: f.provenance.imageSha256,
      sourceFile: "original-synthetic.json",
      sourceSha256: "a".repeat(64),
      minions: { enemy: 5, ally: 0 },
    },
  };
  await open(page, b);
  await expect(page.getByLabel("Original detection comparison")).toHaveCount(0);
  await page
    .getByLabel("Enemy minions count", { exact: true })
    .selectOption("4");
  await page
    .getByLabel("Garen visible", { exact: true })
    .selectOption("visible");
  await expect(
    page.getByRole("button", { name: "Skip to next frame" }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Check answers", exact: true })
    .click();
  await expect(
    page.getByText("Saved · revision 1", { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Original detection comparison")).toBeVisible();
  await expect(
    page.getByText("You counted 1 fewer", { exact: true }),
  ).toBeVisible();
  const original = await exported(page);
  expect(original.annotations).toHaveLength(1);
  expect(original.annotations[0].labels.minions.enemy.value).toBe(4);
  expect(original.annotations[0].reviewedMedia).toBe("frame_only");
  expect(original.annotations[0].editedFields).toContain("minions.enemy.value");
  expect(original.annotations[0].editedFields).not.toContain("abilities.E");
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(
    page.getByLabel("Enemy minions count", { exact: true }),
  ).toHaveValue("4");
  await page
    .getByLabel("Enemy minions count", { exact: true })
    .selectOption("3");
  await page.getByRole("button", { name: "Save & Next", exact: true }).click();
  await expect(page.getByText("Frame 2 of 10", { exact: true })).toBeVisible();
  const updated = await exported(page);
  expect(updated.annotations).toHaveLength(2);
  expect(updated.annotations[0]).toEqual(original.annotations[0]);
  expect(updated.annotations[1].labels.minions.enemy.value).toBe(3);
  await menu(page);
  await page.getByLabel("Import review JSON", { exact: true }).setInputFiles({
    name: "original.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(b)),
  });
  await page
    .getByRole("button", { name: "Previous frame", exact: true })
    .click();
  await expect(
    page.getByLabel("Enemy minions count", { exact: true }),
  ).toHaveValue("3");
  expect((await exported(page)).annotations).toEqual(updated.annotations);
});
test("unsaved drafts recover on reload/tab switches; failed save keeps frame and answers", async ({
  page,
}) => {
  await open(page);
  await page
    .getByLabel("Enemy minions count", { exact: true })
    .selectOption("4");
  await page
    .getByRole("button", { name: "Check answers", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Previous frame", exact: true })
    .isDisabled();
  await page
    .getByLabel("Enemy minions count", { exact: true })
    .selectOption("3");
  await page.getByRole("button", { name: "Play 1v1s", exact: true }).click();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(
    page.getByLabel("Enemy minions count", { exact: true }),
  ).toHaveValue("3");
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(
    page.getByLabel("Enemy minions count", { exact: true }),
  ).toHaveValue("3");
  await expect(page.getByText(/Unsaved answers restored/)).toBeVisible();
  await page.evaluate(() => {
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args: any[]) {
      if (args[1] === "readwrite")
        throw new DOMException(
          "Injected storage failure",
          "QuotaExceededError",
        );
      return original.apply(this, args as any);
    };
  });
  await page.getByRole("button", { name: "Save & Next", exact: true }).click();
  await expect(page.getByText(/Answers were not saved/)).toBeVisible();
  await expect(page.getByText("Frame 1 of 10", { exact: true })).toBeVisible();
  await expect(
    page.getByLabel("Enemy minions count", { exact: true }),
  ).toHaveValue("3");
  const backup = await exported(page);
  expect(backup.annotations.map((a) => a.labels.minions.enemy.value)).toEqual([
    4, 3,
  ]);
  await expect(page.getByText(/still unsaved locally/)).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await page.getByRole("button", { name: "Save & Next", exact: true }).click();
  await expect(page.getByText("Frame 2 of 10", { exact: true })).toBeVisible();
  expect(
    (await exported(page)).annotations.map((a) => a.labels.minions.enemy.value),
  ).toEqual([4, 3]);
});
test("repeated clicks do not create duplicate revisions and predictions stay hidden until commit", async ({
  page,
}) => {
  await open(page);
  await page
    .getByLabel("Friendly minions count", { exact: true })
    .selectOption("0");
  await page.evaluate(() => {
    const d = Object.getOwnPropertyDescriptor(
      IDBTransaction.prototype,
      "oncomplete",
    )!;
    Object.defineProperty(IDBTransaction.prototype, "oncomplete", {
      ...d,
      set(fn: any) {
        d.set!.call(this, (e: Event) =>
          setTimeout(() => fn.call(this, e), 150),
        );
      },
    });
  });
  await page
    .getByRole("button", { name: "Check answers", exact: true })
    .evaluate((b: HTMLButtonElement) => {
      b.click();
      b.click();
    });
  await expect(page.getByLabel("Original detection comparison")).toHaveCount(0);
  await expect(
    page.getByText("Saved · revision 1", { exact: true }),
  ).toBeVisible();
  const saved = await exported(page);
  expect(saved.annotations).toHaveLength(1);
  expect(saved.annotations[0].labels.minions.ally.value).toBe(0);
  await page.getByRole("button", { name: "Save & Next", exact: true }).click();
  expect((await exported(page)).annotations).toHaveLength(1);
});
test("still-only labels and explicit clip review are separate, with technical captions collapsed", async ({
  page,
}) => {
  await open(page);
  for (let i = 0; i < 4; i++)
    await page
      .getByRole("button", { name: "Skip to next frame", exact: true })
      .click();
  await expect(
    page.getByText("Label THIS image", { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Sampled gameplay clip")).not.toBeVisible();
  await page
    .getByText(
      "Optional clip context · answers above refer to the still image",
      { exact: true },
    )
    .click();
  await expect
    .poll(() =>
      page
        .getByLabel("Sampled gameplay clip")
        .evaluate((v: HTMLVideoElement) => v.readyState),
    )
    .toBeGreaterThanOrEqual(1);
  await page
    .getByText("Optional clip questions · Vex ability use", { exact: true })
    .click();
  await expect(
    page.getByLabel("E ability use", { exact: true }),
  ).toBeDisabled();
  await page.getByLabel("I reviewed this clip", { exact: true }).check();
  await page
    .getByLabel("E ability use", { exact: true })
    .selectOption("observed");
  await page
    .getByRole("button", { name: "Check answers", exact: true })
    .click();
  const saved = await exported(page);
  expect(saved.annotations.at(-1)?.reviewedMedia).toBe("frame_and_clip");
  expect(saved.annotations.at(-1)?.editedFields).toContain("abilities.E");
  expect(saved.annotations.at(-1)?.answeredFields).toContain("abilities.E");
  expect(hasReviewedAbilityAnswer(saved.annotations.at(-1)!, "E")).toBe(true);
  await page.screenshot({
    path: "test-results/verify-clean-layout.png",
    fullPage: true,
  });
});
test("automatic inbox deduplicates and resumes labels offline without imports or replacement", async ({
  page,
}) => {
  const b = structuredClone(fixture);
  b.id = "queued-review";
  const text = JSON.stringify(b),
    sha = createHash("sha256").update(text).digest("hex"),
    packetId = "b".repeat(64);
  let offline = false;
  await page.route("**/api/verify/inbox", (route) =>
    route.fulfill({
      json: {
        state: offline ? "offline" : "connected",
        reviews: offline
          ? []
          : [
              {
                packetId,
                reviewId: b.id,
                title: "Curated test",
                createdAt: "2026-10-04T16:02:30.120Z",
                frameCount: 10,
                bytes: Buffer.byteLength(text),
                sha256: sha,
              },
            ],
      },
    }),
  );
  let downloads = 0;
  await page.route(`**/api/verify/reviews/${packetId}`, (route) => {
    downloads++;
    return route.fulfill({ contentType: "application/json", body: text });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByText("Frame 1 of 10", { exact: true })).toBeVisible();
  await page
    .getByLabel("Friendly minions count", { exact: true })
    .selectOption("5");
  await page.getByRole("button", { name: "Save & Next", exact: true }).click();
  const original = await exported(page);
  expect(original.annotations[0].labels.minions.ally.value).toBe(5);
  offline = true;
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByText("Frame 2 of 10", { exact: true })).toBeVisible();
  await menu(page);
  await expect(
    page.getByText(/Mac Host offline or not connected/),
  ).toBeVisible();
  expect((await exported(page)).annotations).toEqual(original.annotations);
  offline = false;
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByText("Frame 2 of 10", { exact: true })).toBeVisible();
  expect(downloads).toBe(1);
  expect((await exported(page)).annotations).toEqual(original.annotations);
});
test("real 0.1.61 export keeps all 14 old records, media, unknowns and still-only caveat", async ({
  page,
}) => {
  test.skip(
    !process.env.ONE01_REAL_REVIEW,
    "Private compatibility input is supplied locally; never committed.",
  );
  const raw = await readFile(process.env.ONE01_REAL_REVIEW!, "utf8"),
    b = JSON.parse(raw);
  const hash = createHash("sha256").update(raw).digest("hex");
  expect(Buffer.byteLength(raw)).toBe(3019769);
  expect(hash).toBe(
    "e4794490cb6a697a9908bcafb6a18b2081ee5a1cbb88a3422ab403a2304961f1",
  );
  await page.goto("/");
  // Reproduce 0.1.61's existing profile, not a new-version import.
  await page.evaluate(async (value) => {
    await new Promise<void>((resolve, reject) => {
      const r = indexedDB.open("101-verification", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("reviews");
      r.onsuccess = () => {
        const db = r.result,
          tx = db.transaction("reviews", "readwrite");
        tx.objectStore("reviews").put(value, "current");
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      r.onerror = () => reject(r.error);
    });
    localStorage.setItem("101-verification-v1-cursor", "0");
  }, b);
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(
    page.getByText("10 of 10 frames saved", { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("ally display color")).toHaveCount(0);
  const before = await exported(page);
  expect(before.annotations).toEqual(b.annotations);
  expect(before.frames).toEqual(b.frames);
  await page
    .getByRole("button", { name: "Check answers", exact: true })
    .click();
  await expect(
    page.getByText(/Recorded perception status: Not ready/),
  ).toBeVisible();
  await expect(
    page
      .getByLabel("Original detection comparison")
      .getByRole("cell", { name: "Not recorded", exact: true }),
  ).toHaveCount(4);
  expect((await exported(page)).annotations).toEqual(b.annotations);
  for (let i = 0; i < 7; i++)
    await page
      .getByRole("button", { name: "Skip to next frame", exact: true })
      .click();
  await page
    .getByText("Optional clip questions · Vex ability use", { exact: true })
    .click();
  await expect(page.getByLabel("E ability use", { exact: true })).toHaveValue(
    "unknown",
  );
  await expect(
    page.getByLabel("I reviewed this clip", { exact: true }),
  ).not.toBeChecked();
  await expect(
    page.getByLabel("E ability use", { exact: true }),
  ).toBeDisabled();
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByText("Frame 8 of 10", { exact: true })).toBeVisible();
  expect((await exported(page)).annotations).toEqual(b.annotations);
  await page
    .getByLabel("Friendly minions count", { exact: true })
    .selectOption("7");
  await page
    .getByRole("button", { name: "Check answers", exact: true })
    .click();
  const corrected = await exported(page);
  expect(corrected.annotations.slice(0, 14)).toEqual(b.annotations);
  expect(corrected.annotations.at(-1)?.reviewedMedia).toBe("frame_only");
  expect(corrected.annotations.at(-1)?.labels.abilities.E).toBe("observed");
  expect(corrected.annotations.at(-1)?.editedFields).not.toContain(
    "abilities.E",
  );
  expect(hasReviewedAbilityAnswer(corrected.annotations.at(-1)!, "E")).toBe(
    false,
  );
  await page
    .getByText("Optional clip questions · Vex ability use", { exact: true })
    .click();
  await page.getByLabel("I reviewed this clip", { exact: true }).check();
  await page
    .getByRole("button", { name: "Check answers", exact: true })
    .click();
  const watchedOnly = await exported(page);
  expect(watchedOnly.annotations.slice(0, 14)).toEqual(b.annotations);
  expect(watchedOnly.annotations.at(-1)?.reviewedMedia).toBe("frame_and_clip");
  expect(hasReviewedAbilityAnswer(watchedOnly.annotations.at(-1)!, "E")).toBe(
    false,
  );
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByText("Frame 8 of 10", { exact: true })).toBeVisible();
  expect((await exported(page)).annotations).toEqual(watchedOnly.annotations);
  await page.getByText("Optional clip questions · Vex ability use", { exact: true }).click();
  await expect(page.getByLabel("E ability use", { exact: true })).toHaveValue("unknown");
  await page.getByLabel("E ability use", { exact: true }).selectOption("observed");
  await page.getByRole("button", { name: "Check answers", exact: true }).click();
  const explicitlyAnswered = await exported(page);
  expect(explicitlyAnswered.annotations.slice(0, 14)).toEqual(b.annotations);
  expect(hasReviewedAbilityAnswer(explicitlyAnswered.annotations.at(-1)!, "E")).toBe(true);
  expect(
    createHash("sha256")
      .update(await readFile(process.env.ONE01_REAL_REVIEW!))
      .digest("hex"),
  ).toBe(hash);
});

test("malformed, oversized and conflicting history imports leave saved labels intact", async ({
  page,
}) => {
  await open(page);
  await page
    .getByLabel("Enemy minions count", { exact: true })
    .selectOption("ambiguous");
  await page
    .getByRole("button", { name: "Check answers", exact: true })
    .click();
  const saved = await exported(page);
  expect(saved.annotations[0].labels.minions.enemy.value).toBeNull();
  await menu(page);
  const input = page.getByLabel("Import review JSON", { exact: true });
  for (const [name, buffer, message] of [
    ["broken.json", Buffer.from("{"), /Invalid review file/],
    ["large.json", Buffer.alloc(25_000_001, 32), /too large/],
    [
      "bad-media.json",
      Buffer.from(
        JSON.stringify({
          ...fixture,
          frames: fixture.frames.map((f: any) => ({
            ...f,
            image: "data:image/png;base64,Yg==",
          })),
        }),
      ),
      /media content/,
    ],
  ] as const) {
    await input.setInputFiles({ name, mimeType: "application/json", buffer });
    await expect(
      page.getByRole("status").filter({ hasText: message }),
    ).toBeVisible();
    expect((await exported(page)).annotations).toEqual(saved.annotations);
  }
  const conflict = structuredClone(saved);
  conflict.annotations[0].labels.garen = "visible";
  await input.setInputFiles({
    name: "conflict.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(conflict)),
  });
  await expect(
    page.getByText(/Different saved answers share this revision/),
  ).toBeVisible();
  expect((await exported(page)).annotations).toEqual(saved.annotations);
});

test("failed inbox packets are bounded and rotated, then recover on reconnect", async ({
  page,
}) => {
  await page.clock.install();
  const reviews = Array.from({ length: 4 }, (_, i) => ({
    ...structuredClone(fixture),
    id: `inbox-${i}`,
  }));
  const texts = reviews.map((b) => JSON.stringify(b));
  const items = reviews.map((b, i) => ({
    packetId: String(i + 1).repeat(64),
    reviewId: b.id,
    title: `Review ${i}`,
    createdAt: "2026-10-04T16:02:30.120Z",
    frameCount: 10,
    bytes: Buffer.byteLength(texts[i]),
    sha256: createHash("sha256").update(texts[i]).digest("hex"),
  }));
  let working = false;
  const attempts: number[] = [];
  await page.route("**/api/verify/inbox", (route) =>
    route.fulfill({ json: { state: "connected", reviews: items } }),
  );
  await page.route("**/api/verify/reviews/*", (route) => {
    const i = items.findIndex((item) =>
      route.request().url().endsWith(item.packetId),
    );
    attempts.push(i);
    if (!working && i === 0) return route.abort("connectionreset");
    if (!working && i === 1)
      return route.fulfill({ status: 404, body: "unavailable" });
    return route.fulfill({
      body: !working && i === 2 ? "{}" : texts[i],
      contentType: "application/json",
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect.poll(() => attempts.length).toBe(3);
  await menu(page);
  await expect(
    page.getByText(/Some review media is unavailable/),
  ).toBeVisible();
  await page.clock.runFor(15000);
  await expect(page.getByText("Frame 1 of 10", { exact: true })).toBeVisible();
  expect(attempts.slice(3)).toEqual([3, 0, 1]);
  await page
    .getByLabel("Friendly minions count", { exact: true })
    .selectOption("5");
  await page.getByRole("button", { name: "Save & Next", exact: true }).click();
  const before = await exported(page);
  working = true;
  await page.clock.runFor(15000);
  await expect(page.getByLabel("Saved reviews").locator("option")).toHaveCount(
    5,
  );
  expect((await exported(page)).annotations).toEqual(before.annotations);
  expect(await page.getByLabel("Saved reviews").inputValue()).toBe("inbox-3");
});

test("inbox repairs missing local media without losing labels or inheriting reviewer identity", async ({
  page,
}) => {
  const original = structuredClone(fixture),
    text = JSON.stringify(original),
    packetId = "e".repeat(64);
  let downloads = 0;
  await page.route("**/api/verify/inbox", (route) =>
    route.fulfill({
      json: {
        state: "connected",
        reviews: [
          {
            packetId,
            reviewId: original.id,
            title: "Recovered review",
            createdAt: "2026-10-04T16:02:30.120Z",
            frameCount: 10,
            bytes: Buffer.byteLength(text),
            sha256: createHash("sha256").update(text).digest("hex"),
          },
        ],
      },
    }),
  );
  await page.route(`**/api/verify/reviews/${packetId}`, (route) => {
    downloads++;
    return route.fulfill({ body: text, contentType: "application/json" });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByText("Frame 1 of 10", { exact: true })).toBeVisible();
  await page
    .getByLabel("Friendly minions count", { exact: true })
    .selectOption("5");
  await page.getByRole("button", { name: "Save & Next", exact: true }).click();
  const before = await exported(page);
  await page.evaluate(async (id) => {
    localStorage.removeItem("101-verification-v1-reviewer");
    await new Promise<void>((resolve, reject) => {
      const r = indexedDB.open("101-verification", 1);
      r.onsuccess = () => {
        const db = r.result,
          tx = db.transaction("reviews", "readwrite"),
          store = tx.objectStore("reviews");
        for (const key of ["current", `review:${id}`]) {
          const value = store.get(key);
          value.onsuccess = () => {
            delete value.result.frames[0].image;
            store.put(value.result, key);
          };
        }
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
  }, original.id);
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByText("Frame 2 of 10", { exact: true })).toBeVisible();
  expect(downloads).toBe(2);
  expect((await exported(page)).annotations).toEqual(before.annotations);
  await page
    .getByLabel("Friendly minions count", { exact: true })
    .selectOption("3");
  await page
    .getByRole("button", { name: "Check answers", exact: true })
    .click();
  const after = await exported(page);
  expect(after.annotations[0]).toEqual(before.annotations[0]);
  expect(after.annotations[1].reviewerId).not.toBe(
    before.annotations[0].reviewerId,
  );
});

test("switching reviews keeps independent cursors and corrections; conflicting import is refused", async ({
  page,
}) => {
  await open(page);
  await page
    .getByLabel("Friendly minions count", { exact: true })
    .selectOption("6");
  await page.getByRole("button", { name: "Save & Next", exact: true }).click();
  const first = await exported(page),
    other = structuredClone(fixture);
  other.id = "another-review";
  await menu(page);
  await page.getByLabel("Import review JSON", { exact: true }).setInputFiles({
    name: "other.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(other)),
  });
  await expect(page.getByText("Frame 1 of 10", { exact: true })).toBeVisible();
  await page
    .getByLabel("Saved reviews", { exact: true })
    .selectOption(first.id);
  await expect(page.getByText("Frame 2 of 10", { exact: true })).toBeVisible();
  expect((await exported(page)).annotations).toEqual(first.annotations);
  const conflict = structuredClone(fixture);
  conflict.frames[0].provenance.frameId++;
  await page.getByLabel("Import review JSON", { exact: true }).setInputFiles({
    name: "conflict.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(conflict)),
  });
  await expect(page.getByText(/different source frames/)).toBeVisible();
  expect((await exported(page)).annotations).toEqual(first.annotations);
});

test("a first inbox arrival preserves a legacy save committed during its download", async ({
  page,
}) => {
  const b = structuredClone(fixture),
    text = JSON.stringify(b),
    packetId = "f".repeat(64);
  const labels = unknownLabels();
  labels.minions.enemy = { certainty: "counted", value: 4, color: "unknown" };
  const legacy = annotate(
    b,
    b.frames[0].id,
    labels,
    "2026-10-04T12:00:00.000Z",
  );
  let started = false,
    release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/verify/inbox", (route) =>
    route.fulfill({
      json: {
        state: "connected",
        reviews: [
          {
            packetId,
            reviewId: b.id,
            title: "Concurrent legacy save",
            createdAt: "2026-10-04T16:02:30.120Z",
            frameCount: 10,
            bytes: Buffer.byteLength(text),
            sha256: createHash("sha256").update(text).digest("hex"),
          },
        ],
      },
    }),
  );
  await page.route(`**/api/verify/reviews/${packetId}`, async (route) => {
    started = true;
    await pending;
    await route.fulfill({ body: text, contentType: "application/json" });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect.poll(() => started).toBe(true);
  await page.evaluate(async (value) => {
    await new Promise<void>((resolve, reject) => {
      const r = indexedDB.open("101-verification", 1);
      r.onsuccess = () => {
        const db = r.result,
          tx = db.transaction("reviews", "readwrite");
        tx.objectStore("reviews").put(value, "current");
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
  }, legacy);
  release();
  await expect(
    page.getByLabel("Enemy minions count", { exact: true }),
  ).toHaveValue("4");
  expect((await exported(page)).annotations).toEqual(legacy.annotations);
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  expect((await exported(page)).annotations).toEqual(legacy.annotations);
});
