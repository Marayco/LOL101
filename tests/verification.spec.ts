import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import {
  verificationBundleSchema,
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
async function recovery(page: Page) {
  await page
    .locator(".verify-recovery")
    .evaluate((e: HTMLDetailsElement) => (e.open = true));
}
async function open(page: Page, b = fixture) {
  await page.goto("/");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await recovery(page);
  await page.getByLabel("Import review JSON", { exact: true }).setInputFiles({
    name: "review.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(b)),
  });
  await expect(
    page.getByText(`Frame 1 of ${b.frames.length}`, { exact: true }),
  ).toBeVisible();
  await page
    .locator(".verify-recovery")
    .evaluate((e: HTMLDetailsElement) => (e.open = false));
}
async function exported(page: Page, id?: string) {
  await recovery(page);
  if (id) await page.getByLabel("Backup batch").selectOption(id);
  const wait = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Export backup", exact: true })
    .click();
  const result = verificationBundleSchema.parse(
    JSON.parse(await readFile((await (await wait).path())!, "utf8")),
  );
  await page
    .locator(".verify-recovery")
    .evaluate((e: HTMLDetailsElement) => (e.open = false));
  return result;
}
async function seed(page: Page, value: any) {
  await page.evaluate(async (b) => {
    await new Promise<void>((resolve, reject) => {
      const r = indexedDB.open("101-verification", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("reviews");
      r.onsuccess = () => {
        const db = r.result,
          tx = db.transaction("reviews", "readwrite");
        tx.objectStore("reviews").put(b, "current");
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      r.onerror = () => reject(r.error);
    });
  }, value);
}
// Read the persisted archive independently of the component's in-memory state.
async function storedReview(page: Page, id: string) {
  return page.evaluate(async (id) => {
    return new Promise<any>((resolve, reject) => {
      const request = indexedDB.open("101-verification", 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction("reviews");
        const read = tx.objectStore("reviews").get(`review:${id}`);
        tx.oncomplete = () => {
          db.close();
          resolve(read.result);
        };
        tx.onabort = tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      };
    });
  }, id);
}
// Hold the save's initial state read at an actual asynchronous boundary. No
// timer, artificial polling delay, or production storage implementation swap.
async function holdSaveStateRead(page: Page, id: string) {
  await page.evaluate((id) => {
    const original = IDBObjectStore.prototype.get;
    (window as any).heldSaveRead = false;
    IDBObjectStore.prototype.get = function (key) {
      const request = original.call(this, key);
      if (key === `batch:${id}`) {
        IDBObjectStore.prototype.get = original;
        request.addEventListener("success", (event) => {
          event.stopImmediatePropagation();
          (window as any).heldSaveRead = true;
        });
      }
      return request;
    };
  }, id);
}
function summary(b: any) {
  const text = JSON.stringify(b);
  return {
    packetId: createHash("sha256").update(b.id).digest("hex"),
    reviewId: b.id,
    title: b.batch?.title ?? b.id,
    createdAt: "2026-10-04T20:00:00.000Z",
    frameCount: b.frames.length,
    bytes: Buffer.byteLength(text),
    sha256: createHash("sha256").update(text).digest("hex"),
  };
}
async function delivery(
  page: Page,
  b: any,
  options: { offline?: () => boolean; log?: boolean } = {},
) {
  const item = summary(b);
  let downloads = 0,
    logs: any[] = [];
  await page.route("**/api/verify/inbox", (r) =>
    r.fulfill({
      json: {
        state: options.offline?.() ? "offline" : "connected",
        reviews: options.offline?.() ? [] : [item],
      },
    }),
  );
  await page.route(`**/api/verify/reviews/${item.packetId}`, (r) => {
    downloads++;
    return r.fulfill({
      body: JSON.stringify(b),
      contentType: "application/json",
    });
  });
  await page.route("**/api/verify/completions", (r) => {
    const body = r.request().postDataJSON();
    logs.push(body);
    return options.log
      ? r.fulfill({
          json: {
            schema: 1,
            completionId: body.completionId,
            reviewId: body.reviewId,
            annotationsSha256: body.annotationsSha256,
            loggedAt: "2026-10-04T22:00:00.000Z",
          },
        })
      : r.fulfill({ status: 503, json: { error: "Old or offline Host" } });
  });
  return { downloads: () => downloads, logs };
}
async function queue(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
}

test("queue distinguishes new, in-progress and completed work without file controls", async ({
  page,
}) => {
  await delivery(page, fixture);
  await queue(page);
  const card = page.getByLabel(`Batch ${fixture.id}`, { exact: true });
  await expect(card).toContainText("New");
  await expect(card).toContainText("0 saved · 10 remaining");
  await expect(
    page.getByRole("button", { name: "Export backup" }),
  ).not.toBeVisible();
  await expect(page.getByLabel("Import review JSON")).not.toBeVisible();
  await card.getByRole("button", { name: "Start batch" }).click();
  await page.getByLabel("Enemy minions count", { exact: true }).fill("4");
  await page.getByRole("button", { name: "Save & next", exact: true }).click();
  await expect(page.getByText("Frame 2 of 10", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "All batches", exact: true }).click();
  await expect(card).toContainText("In progress");
  await expect(card).toContainText("1 saved · 9 remaining");
  await card.getByRole("button", { name: "Continue batch" }).click();
  await expect(page.getByText("Frame 2 of 10", { exact: true })).toBeVisible();
});
test("saves before comparison; accessible navigation marks saved frames and corrections remain until completion", async ({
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
      sourceFile: "synthetic.json",
      sourceSha256: "a".repeat(64),
      minions: { enemy: 5, ally: 0 },
    },
  };
  await open(page, b);
  await expect(page.getByLabel("Original detection comparison")).toHaveCount(0);
  await page.getByLabel("Enemy minions count", { exact: true }).fill("4");
  await expect(page.getByLabel("Frame navigation")).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "All batches" }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: /^Save(?: & compare)?$/, exact: true })
    .click();
  await expect(
    page.getByText("You counted 1 fewer", { exact: true }),
  ).toBeVisible();
  const first = await exported(page);
  expect(first.annotations).toHaveLength(1);
  expect(first.annotations[0].reviewedMedia).toBe("frame_only");
  await page.getByLabel("Enemy minions count", { exact: true }).fill("3");
  await page.getByRole("button", { name: "Save & next", exact: true }).click();
  await page
    .getByRole("button", { name: "Frame 1, saved", exact: true })
    .click();
  await expect(page.getByText("Already saved", { exact: true })).toBeVisible();
  await expect(
    page.getByLabel("Enemy minions count", { exact: true }),
  ).toHaveValue("3");
  const updated = await exported(page);
  expect(updated.annotations[0]).toEqual(first.annotations[0]);
  expect(updated.annotations[1].labels.minions.enemy.value).toBe(3);
});
test("completion is atomic, locked, logged on Mac and deduplicated after reload", async ({
  page,
}) => {
  const b = {
    ...structuredClone(fixture),
    id: "short-batch",
    frames: fixture.frames.slice(0, 2),
  };
  const route = await delivery(page, b, { log: true });
  await queue(page);
  await page.getByRole("button", { name: "Start batch" }).click();
  await page.getByLabel("Friendly minions count", { exact: true }).fill("6");
  await page.getByRole("button", { name: "Save & next", exact: true }).click();
  await expect(page.getByText("Frame 2 of 2", { exact: true })).toBeVisible();
  await page.getByLabel("Enemy minions count", { exact: true }).fill("0");
  await page
    .getByRole("button", { name: "Save & complete batch", exact: true })
    .evaluate((e: HTMLButtonElement) => {
      e.click();
      e.click();
    });
  const history = page.getByLabel("Completed batch short-batch", {
    exact: true,
  });
  await expect(history).toContainText("Logged on Mac");
  await expect(page.getByRole("button", { name: "Start batch" })).toHaveCount(
    0,
  );
  await expect(page.getByLabel("Enemy minions count")).toHaveCount(0);
  const saved = await exported(page, b.id);
  expect(saved.annotations).toHaveLength(2);
  expect(route.logs).toHaveLength(1);
  expect(route.logs[0]).not.toHaveProperty("annotations");
  expect(route.logs[0]).not.toHaveProperty("frames");
  expect(route.logs[0].annotationsSha256).toBe(
    createHash("sha256")
      .update(JSON.stringify(saved.annotations))
      .digest("hex"),
  );
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(history).toContainText("Logged on Mac");
  expect(route.downloads()).toBe(1);
  expect((await exported(page, b.id)).annotations).toEqual(saved.annotations);
  const changed = structuredClone(saved);
  changed.annotations.push({
    ...changed.annotations[0],
    revision: 2,
    savedAt: "2026-10-04T23:00:00.000Z",
  });
  await recovery(page);
  await page.getByLabel("Import review JSON").setInputFiles({
    name: "changed.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(changed)),
  });
  await expect(page.getByText(/completed and locked/).first()).toBeVisible();
  expect((await exported(page, b.id)).annotations).toEqual(saved.annotations);
});
test("offline completion remains pending across restart and retries same log after reconnect", async ({
  page,
}) => {
  await page.clock.install();
  const b = {
    ...structuredClone(fixture),
    id: "offline-completion",
    frames: fixture.frames.slice(0, 1),
  };
  let offline = false;
  await delivery(page, b, { offline: () => offline });
  await queue(page);
  await page.getByRole("button", { name: "Start batch" }).click();
  offline = true;
  await page
    .getByRole("button", { name: "Save & complete batch", exact: true })
    .click();
  const row = page.getByLabel("Completed batch offline-completion", {
    exact: true,
  });
  await expect(row).toContainText("Pending Mac confirmation");
  const saved = await exported(page, b.id);
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(row).toContainText("Pending Mac confirmation");
  let log: any;
  await page.route("**/api/verify/completions", (r) => {
    log = r.request().postDataJSON();
    return r.fulfill({
      json: {
        schema: 1,
        completionId: log.completionId,
        reviewId: log.reviewId,
        annotationsSha256: log.annotationsSha256,
        loggedAt: "2026-10-04T22:00:00.000Z",
      },
    });
  });
  offline = false;
  await page.clock.runFor(15000);
  await expect(row).toContainText("Logged on Mac");
  expect((await exported(page, b.id)).annotations).toEqual(saved.annotations);
});
test("save failure on final frame does not advance, complete or submit and drafts survive reload", async ({
  page,
}) => {
  const b = {
    ...structuredClone(fixture),
    id: "save-failure",
    frames: fixture.frames.slice(0, 1),
  };
  const route = await delivery(page, b, { log: true });
  await queue(page);
  await page.getByRole("button", { name: "Start batch" }).click();
  await page.getByLabel("Enemy minions count", { exact: true }).fill("3");
  await page.evaluate(() => {
    const orig = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args: any[]) {
      if (args[1] === "readwrite")
        throw new DOMException("Injected failure", "QuotaExceededError");
      return orig.apply(this, args as any);
    };
  });
  await page
    .getByRole("button", { name: "Save & complete batch", exact: true })
    .click();
  await expect(page.getByText(/Answers were not saved/)).toBeVisible();
  await expect(page.getByText("Frame 1 of 1", { exact: true })).toBeVisible();
  expect(route.logs).toHaveLength(0);
  await expect(
    page.getByLabel("Enemy minions count", { exact: true }),
  ).toHaveValue("3");
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByText(/Unsaved answers restored/)).toBeVisible();
  await page
    .getByRole("button", { name: "Save & complete batch", exact: true })
    .click();
  await expect(
    page.getByLabel("Completed batch save-failure", { exact: true }),
  ).toContainText("Logged on Mac");
});
test("legacy complete current-only profile migrates to locked history preserving all actual 14 records and media", async ({
  page,
}) => {
  test.skip(
    !process.env.ONE01_REAL_REVIEW,
    "Local private compatibility evidence only",
  );
  const bytes = await readFile(process.env.ONE01_REAL_REVIEW!),
    b = JSON.parse(bytes.toString());
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    "e4794490cb6a697a9908bcafb6a18b2081ee5a1cbb88a3422ab403a2304961f1",
  );
  await page.goto("/");
  await seed(page, b);
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  const row = page.getByLabel(`Completed batch ${b.id}`, { exact: true });
  await expect(row).toContainText("Earlier review · saved locally");
  await expect(row).toContainText(
    "No submission or Mac acknowledgment is assumed",
  );
  await expect(page.getByLabel("Enemy minions count")).toHaveCount(0);
  await expect(page.locator("video")).toHaveCount(0);
  const before = await exported(page, b.id);
  expect(before.annotations).toEqual(b.annotations);
  expect(before.frames).toEqual(b.frames);
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(row).toContainText("Earlier review");
  expect((await exported(page, b.id)).annotations).toEqual(b.annotations);
  expect(
    createHash("sha256")
      .update(await readFile(process.env.ONE01_REAL_REVIEW!))
      .digest("hex"),
  ).toBe(createHash("sha256").update(bytes).digest("hex"));
});
test("late arrivals cannot replace unsaved work; duplicate delivery resumes offline without new revisions", async ({
  page,
}) => {
  await page.clock.install();
  const fresh = { ...structuredClone(fixture), id: "new-arrival" };
  let arrives = false,
    offline = false;
  const item = summary(fresh);
  let downloads = 0;
  await page.route("**/api/verify/inbox", (r) =>
    r.fulfill({
      json: {
        state: offline ? "offline" : "connected",
        reviews: arrives && !offline ? [item] : [],
      },
    }),
  );
  await page.route(`**/api/verify/reviews/${item.packetId}`, (r) => {
    downloads++;
    return r.fulfill({
      body: JSON.stringify(fresh),
      contentType: "application/json",
    });
  });
  await open(page);
  await page.getByLabel("Enemy minions count", { exact: true }).fill("6");
  arrives = true;
  await page.clock.runFor(15000);
  await expect(
    page.getByLabel("Enemy minions count", { exact: true }),
  ).toHaveValue("6");
  await page.getByRole("button", { name: "Save & next", exact: true }).click();
  const before = await exported(page);
  await page.getByRole("button", { name: "All batches" }).click();
  await expect(
    page.getByLabel("Batch new-arrival", { exact: true }),
  ).toContainText("New");
  await page
    .getByLabel(`Batch ${fixture.id}`, { exact: true })
    .getByRole("button", { name: "Continue batch" })
    .click();
  await expect(page.getByText("Frame 2 of 10", { exact: true })).toBeVisible();
  offline = true;
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByText("Frame 2 of 10", { exact: true })).toBeVisible();
  expect((await exported(page)).annotations).toEqual(before.annotations);
  offline = false;
  await page.clock.runFor(15000);
  expect(downloads).toBe(1);
});
test("inbox repairs missing media while retaining partial legacy labels and reviewer separation", async ({
  page,
}) => {
  const b = structuredClone(fixture);
  const route = await delivery(page, b);
  await queue(page);
  await page.getByRole("button", { name: "Start batch" }).click();
  await page.getByLabel("Friendly minions count", { exact: true }).fill("5");
  await page.getByRole("button", { name: "Save & next", exact: true }).click();
  const before = await exported(page);
  await page.evaluate(async (id) => {
    localStorage.removeItem("101-verification-v1-reviewer");
    await new Promise<void>((resolve, reject) => {
      const r = indexedDB.open("101-verification", 1);
      r.onsuccess = () => {
        const db = r.result,
          tx = db.transaction("reviews", "readwrite"),
          s = tx.objectStore("reviews");
        for (const k of ["current", `review:${id}`]) {
          const v = s.get(k);
          v.onsuccess = () => {
            delete v.result.frames[0].image;
            s.put(v.result, k);
          };
        }
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
  }, b.id);
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Continue batch" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Continue batch" }).click();
  await expect(page.getByText("Frame 2 of 10", { exact: true })).toBeVisible();
  expect(route.downloads()).toBe(2);
  expect((await exported(page)).annotations).toEqual(before.annotations);
  await page.getByRole("button", { name: /^Save(?: & compare)?$/ }).click();
  const after = await exported(page);
  expect(after.annotations[0]).toEqual(before.annotations[0]);
  expect(after.annotations[1].reviewerId).not.toBe(
    before.annotations[0].reviewerId,
  );
});
test("malformed, oversized and conflicting imports cannot replace saved labels", async ({
  page,
}) => {
  await open(page);
  await page
    .getByRole("button", {
      name: "Partly hidden / unsure: Enemy minions",
      exact: true,
    })
    .click();
  await page.getByRole("button", { name: /^Save(?: & compare)?$/ }).click();
  const before = await exported(page);
  await recovery(page);
  const input = page.getByLabel("Import review JSON");
  for (const [name, buffer, message] of [
    ["bad.json", Buffer.from("{"), /Invalid review file/],
    ["big.json", Buffer.alloc(25000001, 32), /too large/],
    [
      "changed.json",
      Buffer.from(
        JSON.stringify({
          ...before,
          annotations: before.annotations.map((a) => ({
            ...a,
            labels: { ...a.labels, garen: "visible" },
          })),
        }),
      ),
      /Different saved answers share this revision/,
    ],
  ] as const) {
    await input.setInputFiles({ name, mimeType: "application/json", buffer });
    await expect(page.getByText(message).first()).toBeVisible();
    expect((await exported(page)).annotations).toEqual(before.annotations);
    await recovery(page);
  }
});
test("failed packet attempts stay bounded and rotated; later batches arrive", async ({
  page,
}) => {
  await page.clock.install();
  const bs = Array.from({ length: 4 }, (_, i) => ({
      ...structuredClone(fixture),
      id: `retry-${i}`,
    })),
    items = bs.map(summary);
  let working = false;
  const attempts: number[] = [];
  await page.route("**/api/verify/inbox", (r) =>
    r.fulfill({ json: { state: "connected", reviews: items } }),
  );
  await page.route("**/api/verify/reviews/*", (r) => {
    const i = items.findIndex((item) =>
      r.request().url().endsWith(item.packetId),
    );
    attempts.push(i);
    return !working && i < 3
      ? r.fulfill({ status: 404 })
      : r.fulfill({
          body: JSON.stringify(bs[i]),
          contentType: "application/json",
        });
  });
  await queue(page);
  await expect.poll(() => attempts.length).toBe(3);
  await page.clock.runFor(15000);
  await expect(page.getByLabel("Batch retry-3", { exact: true })).toBeVisible();
  expect(attempts.slice(3)).toEqual([3, 0, 1]);
  working = true;
  await page.clock.runFor(15000);
  await expect(page.locator(".verify-batch-card")).toHaveCount(4);
});
test("legacy concurrent current-only save is preserved during first packet arrival", async ({
  page,
}) => {
  const b = structuredClone(fixture),
    item = summary(b),
    labels = unknownLabels();
  labels.minions.enemy = { certainty: "counted", value: 4, color: "unknown" };
  const legacy = annotate(
    b,
    b.frames[0].id,
    labels,
    "2026-10-04T12:00:00.000Z",
  );
  let started = false,
    release!: () => void;
  const pending = new Promise<void>((r) => (release = r));
  await page.route("**/api/verify/inbox", (r) =>
    r.fulfill({ json: { state: "connected", reviews: [item] } }),
  );
  await page.route(`**/api/verify/reviews/${item.packetId}`, async (r) => {
    started = true;
    await pending;
    await r.fulfill({
      body: JSON.stringify(b),
      contentType: "application/json",
    });
  });
  await queue(page);
  await expect.poll(() => started).toBe(true);
  await seed(page, legacy);
  release();
  await expect(
    page.getByRole("button", { name: "Continue batch" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Continue batch" }).click();
  await expect(page.getByText("Frame 2 of 10", { exact: true })).toBeVisible();
  expect((await exported(page)).annotations).toEqual(legacy.annotations);
});
test("incorrect Mac acknowledgment leaves completion pending and locked", async ({
  page,
}) => {
  const b = {
    ...structuredClone(fixture),
    id: "bad-ack",
    frames: fixture.frames.slice(0, 1),
  };
  await delivery(page, b);
  await page.route("**/api/verify/completions", (r) =>
    r.fulfill({
      json: {
        schema: 1,
        completionId: crypto.randomUUID(),
        reviewId: b.id,
        annotationsSha256: "a".repeat(64),
        loggedAt: "2026-10-04T22:00:00.000Z",
      },
    }),
  );
  await queue(page);
  await page.getByRole("button", { name: "Start batch" }).click();
  await page.getByRole("button", { name: "Save & complete batch" }).click();
  await expect(
    page.getByLabel("Completed batch bad-ack", { exact: true }),
  ).toContainText("Pending Mac confirmation");
  await expect(page.getByLabel("Enemy minions count")).toHaveCount(0);
});

test("completion in another tab prevents a stale correction from changing locked labels", async ({
  page,
  context,
}) => {
  const b = {
    ...structuredClone(fixture),
    id: "two-tab-lock",
    frames: fixture.frames.slice(0, 1),
  };
  await delivery(page, b, { log: true });
  await queue(page);
  await page.getByRole("button", { name: "Start batch" }).click();
  const other = await context.newPage();
  await other.addInitScript(() => {
    (window as any).desktop101 = {
      platform: "win32",
      status: async () => ({ version: "test", phase: "idle" }),
      subscribe: () => () => {},
    };
  });
  await other.route("**/api/verify/inbox", (r) =>
    r.fulfill({ json: { state: "offline", reviews: [] } }),
  );
  await queue(other);
  await expect(
    other.getByLabel("Enemy minions count", { exact: true }),
  ).toBeVisible();
  await other.getByLabel("Enemy minions count", { exact: true }).fill("9");
  await page.getByLabel("Enemy minions count", { exact: true }).fill("3");
  await page.getByRole("button", { name: "Save & complete batch" }).click();
  await expect(
    page.getByLabel("Completed batch two-tab-lock", { exact: true }),
  ).toBeVisible();
  await other.getByRole("button", { name: "Save & complete batch" }).click();
  await expect(other.getByText(/completed and locked/).first()).toBeVisible();
  const saved = await exported(page, b.id);
  expect(saved.annotations).toHaveLength(1);
  expect(saved.annotations[0].labels.minions.enemy.value).toBe(3);
  await other.close();
});

test("partial legacy labels are bound to the original delivered packet before completion is logged", async ({
  page,
}) => {
  const original = {
    ...structuredClone(fixture),
    id: "partial-legacy",
    frames: fixture.frames.slice(0, 2),
  };
  const prior = annotate(
    original,
    original.frames[0].id,
    { ...unknownLabels(), notes: "Preserved earlier label" },
    "2026-10-04T12:00:00.000Z",
  );
  const route = await delivery(page, original, { log: true });
  await page.goto("/");
  await seed(page, prior);
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Continue batch" }),
  ).toBeVisible();
  await expect.poll(route.downloads).toBe(1);
  await page.getByRole("button", { name: "Continue batch" }).click();
  await expect(page.getByText("Frame 2 of 2", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save & complete batch" }).click();
  await expect(
    page.getByLabel("Completed batch partial-legacy", { exact: true }),
  ).toContainText("Logged on Mac");
  const saved = await exported(page, original.id);
  expect(saved.annotations[0]).toEqual(prior.annotations[0]);
  expect(saved.frames).toEqual(original.frames);
  expect(route.logs).toHaveLength(1);
});

test("guided points persist through draft/reload/save/export and stay separate from counts", async ({
  page,
}) => {
  await open(page);
  await expect(
    page.getByLabel("Enemy minions count", { exact: true }),
  ).toHaveValue("");
  await page
    .locator(".verify-extra-count")
    .evaluate((e: HTMLDetailsElement) => (e.open = true));
  await expect(
    page.getByLabel("Team unclear minions count", { exact: true }),
  ).toHaveValue("0");
  await page
    .getByRole("button", {
      name: "Can't tell: Team unclear minions",
      exact: true,
    })
    .click();
  await page
    .locator(".verify-point-controls")
    .evaluate((e: HTMLDetailsElement) => (e.open = true));
  await page.getByRole("button", { name: "Mark Garen", exact: true }).click();
  await page
    .locator(".verify-anchor-choice")
    .evaluate((e: HTMLDetailsElement) => (e.open = true));
  await page
    .getByLabel("Anchor", { exact: true })
    .selectOption("nameplate_center");
  await page.getByRole("button", { name: "Mark Garen", exact: true }).click();
  const image = page.locator(".verify-point-image img");
  await image.click({
    position: {
      x: (await image.boundingBox())!.width * 0.25,
      y: (await image.boundingBox())!.height * 0.5,
    },
  });
  await expect(page.getByLabel("Original detection comparison")).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.locator(".verify-point")).toHaveCount(1);
  await page
    .locator(".verify-point-controls")
    .evaluate((e: HTMLDetailsElement) => (e.open = true));
  await page
    .locator(".verify-point-list")
    .evaluate((e: HTMLDetailsElement) => (e.open = true));
  await page.getByRole("button", { name: /Edit mark 1:/ }).click();
  await image.click({
    position: {
      x: (await image.boundingBox())!.width * 0.6,
      y: (await image.boundingBox())!.height * 0.4,
    },
  });
  await page.getByRole("button", { name: "Undo mark edit" }).click();
  await page
    .getByRole("button", { name: "Mark Friendly minion", exact: true })
    .click();
  await page
    .locator(".verify-anchor-choice")
    .evaluate((e: HTMLDetailsElement) => (e.open = true));
  await page.getByLabel("Anchor", { exact: true }).selectOption("body_center");
  await image.click({
    position: {
      x: (await image.boundingBox())!.width * 0.4,
      y: (await image.boundingBox())!.height * 0.7,
    },
  });
  await page
    .getByRole("button", { name: "Remove mark 2", exact: true })
    .click();
  await page.getByRole("button", { name: "Undo mark edit" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const b = await exported(page),
    a = b.annotations.at(-1)!;
  expect(a.labels.localization?.points).toHaveLength(2);
  expect(a.labels.localization?.points[0].x).toBeCloseTo(0.25, 2);
  expect(a.labels.localization?.points[0].y).toBeCloseTo(0.5, 2);
  expect(a.labels.localization?.points[0].anchor).toBe("nameplate_center");
  expect(a.labels.minions.ally.certainty).toBe("unknown");
  expect(a.labels.minions.unassigned.certainty).toBe("unknown");
  expect(a.provenance).toEqual(b.frames[0].provenance);
  await page.getByRole("button", { name: "Save & next", exact: true }).click();
  await page
    .getByRole("button", { name: "Frame 1, saved", exact: true })
    .click();
  await expect(page.locator(".verify-point")).toHaveCount(2);
});

test("reload before save acceptance restores the draft without inventing a saved revision", async ({
  page,
}) => {
  const b = { ...structuredClone(fixture), id: "interrupted-save-read" };
  await open(page, b);
  await page.getByLabel("Friendly minions count", { exact: true }).fill("4");
  await holdSaveStateRead(page, b.id);
  await page
    .getByRole("button", { name: "Save", exact: true })
    .evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
  await page.waitForFunction(() => (window as any).heldSaveRead === true);
  await expect(page.locator(".verify-save-state")).toHaveText("Saving…");
  expect((await storedReview(page, b.id)).annotations).toHaveLength(0);
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(
    page.getByText("Unsaved answers restored. Save them to continue.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByLabel("Friendly minions count", { exact: true }),
  ).toHaveValue("4");
  expect((await storedReview(page, b.id)).annotations).toHaveLength(0);
  await page
    .getByRole("button", { name: "Save", exact: true })
    .evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
  await expect(
    page.getByText("Answers saved on this computer.", { exact: true }),
  ).toBeVisible();
  const saved = await storedReview(page, b.id);
  expect(saved.annotations).toHaveLength(1);
  expect(saved.annotations[0].revision).toBe(1);
  expect(saved.annotations[0].labels.minions.ally).toMatchObject({
    certainty: "counted",
    value: 4,
  });
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await page
    .getByRole("button", { name: "Frame 1, saved", exact: true })
    .click();
  await expect(page.locator(".verify-save-state")).toHaveText(
    "Saved · revision 1",
  );
  expect(await storedReview(page, b.id)).toEqual(saved);
});

test("aborted correction keeps the accepted revision and draft; repeated retries commit once", async ({
  page,
}) => {
  const b = { ...structuredClone(fixture), id: "aborted-save-correction" };
  await open(page, b);
  await page.getByLabel("Friendly minions count", { exact: true }).fill("6");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByText("Answers saved on this computer.", { exact: true }),
  ).toBeVisible();
  const first = await storedReview(page, b.id);
  await page
    .getByRole("button", {
      name: "Partly hidden / unsure: Friendly minions",
      exact: true,
    })
    .click();
  await page.evaluate((id) => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      const request = original.call(this, value, key);
      if (key === `review:${id}` && value.annotations.length === 2) {
        IDBObjectStore.prototype.put = original;
        const tx = this.transaction;
        request.addEventListener("success", () => tx.abort(), { once: true });
      }
      return request;
    };
  }, b.id);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/Answers were not saved/)).toBeVisible();
  expect(await storedReview(page, b.id)).toEqual(first);
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(
    page.getByText("Unsaved answers restored. Save them to continue.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Partly hidden / unsure: Friendly minions",
      exact: true,
    }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(await storedReview(page, b.id)).toEqual(first);
  await page
    .getByRole("button", { name: "Save", exact: true })
    .evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
  await expect(
    page.getByText("Answers saved on this computer.", { exact: true }),
  ).toBeVisible();
  const corrected = await storedReview(page, b.id);
  expect(corrected.annotations).toHaveLength(2);
  expect(corrected.annotations[0]).toEqual(first.annotations[0]);
  expect(corrected.frames).toEqual(first.frames);
  expect(corrected.annotations[1].revision).toBe(2);
  expect(corrected.annotations[1].labels.minions.ally).toMatchObject({
    certainty: "ambiguous",
    value: null,
  });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator(".verify-save-state")).toHaveText(
    "Saved · revision 2",
  );
  expect(await storedReview(page, b.id)).toEqual(corrected);
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await page
    .getByRole("button", { name: "Frame 1, saved", exact: true })
    .click();
  await expect(page.locator(".verify-save-state")).toHaveText(
    "Saved · revision 2",
  );
  await expect(
    page.getByRole("button", {
      name: "Partly hidden / unsure: Friendly minions",
      exact: true,
    }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(await storedReview(page, b.id)).toEqual(corrected);
});

test("compact counts fit low-height Windows views and preserve explicit saved uncertainty", async ({
  page,
}) => {
  await page.setViewportSize({ width: 880, height: 481 });
  await open(page);
  const input = page.getByLabel("Friendly minions count", { exact: true });
  await input.fill("4");
  await input.press("ArrowUp");
  await expect(input).toHaveValue("5");
  await page
    .getByRole("button", { name: "Increase Friendly minions count" })
    .click();
  await expect(input).toHaveValue("6");
  await page
    .getByRole("button", { name: "Can't tell: Friendly minions", exact: true })
    .click();
  await expect(input).toHaveValue("");
  await page
    .locator(".verify-extra-count")
    .evaluate((e: HTMLDetailsElement) => (e.open = true));
  await page
    .getByRole("button", {
      name: "Partly hidden / unsure: Team unclear minions",
      exact: true,
    })
    .click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // A click starts an asynchronous save. Reload only after the transaction's
  // acceptance is visible, then verify the stored archive as well as the UI.
  await expect(
    page.getByText("Answers saved on this computer.", { exact: true }),
  ).toBeVisible();
  const saved = await storedReview(page, fixture.id);
  expect(saved.annotations).toHaveLength(1);
  expect(saved.annotations[0].labels.minions.unassigned).toMatchObject({
    certainty: "ambiguous",
    value: null,
  });
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  // Select the saved frame explicitly rather than relying on the restored cursor.
  await page
    .getByRole("button", { name: "Frame 1, saved", exact: true })
    .click();
  await page
    .locator(".verify-extra-count")
    .evaluate((e: HTMLDetailsElement) => (e.open = true));
  await expect(
    page.getByLabel("Team unclear minions count", { exact: true }),
  ).toHaveValue("");
  const uncertainty = page.getByRole("button", {
    name: "Partly hidden / unsure: Team unclear minions",
    exact: true,
  });
  await expect(uncertainty).toHaveAttribute("aria-pressed", "true");
  expect(await storedReview(page, fixture.id)).toEqual(saved);
  await uncertainty.scrollIntoViewIfNeeded();
  await expect(uncertainty).toBeInViewport();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
});

test.describe("point overlay at high DPI", () => {
  test.use({ deviceScaleFactor: 2 });
  test("marks stay aligned after resize and CSS zoom", async ({ page }) => {
    await open(page);
    await page
      .locator(".verify-point-controls")
      .evaluate((e: HTMLDetailsElement) => (e.open = true));
    await page.getByRole("button", { name: "Mark Garen", exact: true }).click();
    const image = page.locator(".verify-point-image img");
    const rect = (await image.boundingBox())!;
    await image.click({
      position: { x: rect.width * 0.3, y: rect.height * 0.6 },
    });
    for (const width of [1440, 880, 720]) {
      await page.setViewportSize({ width, height: 650 });
      await page
        .locator(".verify-point-image")
        .evaluate((e: HTMLElement) => (e.style.zoom = "1.25"));
      const current = (await image.boundingBox())!,
        mark = (await page.locator(".verify-point").boundingBox())!;
      expect((mark.x + mark.width / 2 - current.x) / current.width).toBeCloseTo(
        0.3,
        2,
      );
      expect(
        (mark.y + mark.height / 2 - current.y) / current.height,
      ).toBeCloseTo(0.6, 2);
    }
    await page
      .locator(".verify-evidence")
      .screenshot({ path: ".101/verify-point-candidate/point-controls.png" });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const result = await exported(page);
    expect(
      result.annotations.at(-1)?.labels.localization?.points[0].x,
    ).toBeCloseTo(0.3, 2);
    await page.screenshot({
      path: ".101/verify-points-high-dpi.png",
      fullPage: true,
    });
  });
});

test("completed ZIP downloads only after the atomic lock without altering saved labels", async ({
  page,
}) => {
  const b = {
    ...structuredClone(fixture),
    id: "zip-local",
    frames: [fixture.frames[0]],
  };
  await open(page, b);
  await expect(
    page.getByRole("button", { name: "Export completed ZIP" }),
  ).toHaveCount(0);
  await page.getByLabel("Enemy minions count", { exact: true }).fill("2");
  await page
    .getByRole("button", { name: "Save & complete batch", exact: true })
    .click();
  const card = page.getByLabel("Completed batch zip-local", { exact: true });
  const download = page.waitForEvent("download");
  await card
    .getByRole("button", { name: "Export completed ZIP", exact: true })
    .click();
  const file = await (await download).path();
  const bytes = await readFile(file!);
  expect(bytes.readUInt32LE(0)).toBe(0x04034b50);
  await expect(card.getByLabel("Completed and locked")).toBeVisible();
  expect(
    (await exported(page, "zip-local")).annotations[0].labels.minions.enemy
      .value,
  ).toBe(2);
});

test("optional sparse points hide without changing saved anchors, and minions have no nameplate choice", async ({
  page,
}) => {
  await open(page);
  await expect(
    page.getByText("Bar colors (optional)", { exact: true }),
  ).toHaveCount(0);
  await page
    .locator(".verify-point-controls")
    .evaluate((e: HTMLDetailsElement) => (e.open = true));
  await page
    .getByRole("button", { name: "Mark Friendly minion", exact: true })
    .click();
  await page
    .locator(".verify-anchor-choice")
    .evaluate((e: HTMLDetailsElement) => (e.open = true));
  await expect(
    page
      .getByLabel("Anchor", { exact: true })
      .locator("option[value=nameplate_center]"),
  ).toHaveCount(0);
  await page
    .getByLabel("Anchor", { exact: true })
    .selectOption("health_bar_center");
  const image = page.locator(".verify-point-image img"),
    box = (await image.boundingBox())!;
  await image.click({ position: { x: box.width * 0.4, y: box.height * 0.4 } });
  await expect(page.locator(".verify-point")).toBeVisible();
  await page.getByRole("button", { name: "Hide marks", exact: true }).click();
  await expect(page.locator(".verify-point")).toBeHidden();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const saved = await exported(page),
    point = saved.annotations[0].labels.localization;
  expect(point?.coverage).toBe("partial");
  expect(point?.points[0].anchor).toBe("health_bar_center");
  expect(saved.annotations[0].labels.minions.ally.value).toBeNull();
  await page.getByRole("button", { name: "Show 1 marks", exact: true }).click();
  await expect(page.locator(".verify-point")).toBeVisible();
});

test("unfinished frames remain editable, completed images reopen read-only without unlocking annotations", async ({
  page,
}) => {
  const b = {
    ...structuredClone(fixture),
    id: "read-only-history",
    frames: fixture.frames.slice(0, 2),
  };
  await open(page, b);
  await page.getByLabel("Enemy minions count", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Save & next", exact: true }).click();
  await page
    .getByRole("button", { name: "Previous frame", exact: true })
    .click();
  await page.getByLabel("Enemy minions count", { exact: true }).fill("3");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Next frame", exact: true }).click();
  await page
    .getByRole("button", { name: "Save & complete batch", exact: true })
    .click();
  const before = await exported(page, b.id);
  await page
    .getByRole("button", { name: "View saved frames", exact: true })
    .click();
  await expect(
    page.getByLabel("Enemy minions count", { exact: true }),
  ).toHaveValue("3");
  await expect(
    page.getByLabel("Enemy minions count", { exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Next frame", exact: true }).click();
  await expect(page.getByText("Frame 2 of 2", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "All batches", exact: true }).click();
  expect((await exported(page, b.id)).annotations).toEqual(before.annotations);
});

test.describe("review image zoom", () => {
  test.use({ deviceScaleFactor: 2 });
  test("zoom/pan/resize preserve original coordinates, pan adds no marks and next frame resets fit", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await open(page);
    await page.locator(".verify-point-controls>summary").click();
    await page
      .getByRole("button", { name: "Mark Enemy minion", exact: true })
      .click();
    const image = page.locator(".verify-point-image img");
    async function place(x: number, y: number) {
      const r = (await image.boundingBox())!;
      await page.mouse.click(r.x + r.width * x, r.y + r.height * y);
    }
    await image.scrollIntoViewIfNeeded();
    await place(0.5, 0.5);
    await expect(page.locator(".verify-point")).toHaveCount(1);
    const start = (await image.boundingBox())!;
    await page.mouse.move(
      start.x + start.width / 2,
      start.y + start.height / 2,
    );
    await page.mouse.wheel(0, -810.93);
    await expect(page.locator(".verify-zoom-controls")).toContainText("225%");
    await expect(image).toHaveCSS("cursor", "default");
    await place(0.6, 0.55);
    await expect(page.locator(".verify-point")).toHaveCount(2);
    const viewport = page.locator(".verify-image-viewport");
    await viewport.scrollIntoViewIfNeeded();
    const r = (await viewport.boundingBox())!,
      before = await viewport.evaluate((e) => e.scrollLeft);
    await page.mouse.move(r.x + r.width * 0.3, r.y + r.height * 0.25);
    await page.mouse.down();
    await page.mouse.move(r.x + r.width * 0.3 - 60, r.y + r.height * 0.25, {
      steps: 6,
    });
    await expect(image).toHaveCSS("cursor", "default");
    await page.mouse.up();
    await expect(page.locator(".verify-point")).toHaveCount(2);
    expect(await viewport.evaluate((e) => e.scrollLeft)).toBeGreaterThan(
      before,
    );
    await viewport.focus();
    const keyboardBefore = await viewport.evaluate((e) => e.scrollLeft);
    await page.keyboard.press("ArrowRight");
    expect(await viewport.evaluate((e) => e.scrollLeft)).toBeGreaterThan(
      keyboardBefore,
    );
    await page.setViewportSize({ width: 1000, height: 700 });
    for (const [index, x, y] of [
      [0, 0.5, 0.5],
      [1, 0.6, 0.55],
    ]) {
      const imageRect = (await image.boundingBox())!,
        mark = (await page.locator(".verify-point").nth(index).boundingBox())!;
      expect(
        (mark.x + mark.width / 2 - imageRect.x) / imageRect.width,
      ).toBeCloseTo(x, 2);
      expect(
        (mark.y + mark.height / 2 - imageRect.y) / imageRect.height,
      ).toBeCloseTo(y, 2);
    }
    await page.getByRole("button", { name: "Fit image", exact: true }).click();
    const fit = (await image.boundingBox())!;
    await page.mouse.move(fit.x + fit.width / 2, fit.y + fit.height / 2);
    await page.mouse.wheel(0, -400);
    await expect(page.locator(".verify-zoom-controls")).toContainText("149%");
    await page.locator(".verify-point-list>summary").click();
    await page
      .getByRole("button", {
        name: "Edit mark 1: Enemy minion · Body center",
        exact: true,
      })
      .click();
    await viewport.scrollIntoViewIfNeeded();
    await place(0.45, 0.5);
    await page
      .getByRole("button", { name: "Undo mark edit", exact: true })
      .click();
    await page
      .getByRole("button", { name: /^Save(?: & compare)?$/, exact: true })
      .click();
    const saved = await exported(page),
      marks = saved.annotations.at(-1)!.labels.localization!;
    expect(marks.coordinateSpace).toBe("normalized_original_image");
    expect(marks.points).toHaveLength(2);
    expect(marks.points[0].x).toBeCloseTo(0.5, 2);
    expect(marks.points[1].x).toBeCloseTo(0.6, 2);
    expect(marks.points[1].y).toBeCloseTo(0.55, 2);
    expect(saved.frames).toEqual(fixture.frames);
    await page.getByRole("button", { name: "Next frame", exact: true }).click();
    await expect(page.locator(".verify-zoom-controls")).toContainText("100%");
  });
});
