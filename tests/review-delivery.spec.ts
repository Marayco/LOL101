import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const fixture = JSON.parse(
  await readFile("tests/fixtures/verification.json", "utf8"),
);
function bundle(id: string) {
  return {
    ...fixture,
    id,
    frames: [{ ...fixture.frames[0], clip: undefined }],
    annotations: [],
  };
}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
async function mockBridge(page: Page) {
  await page.addInitScript(() => {
    const key = "mock-completed-delivery",
      listeners = new Set<(s: any) => void>();
    let status = JSON.parse(localStorage.getItem(key) ?? "null") ?? {
      supported: true,
      configured: false,
      enabled: false,
      queued: 0,
      message: "Completed ZIP delivery is off.",
      batches: {},
      batchKeys: {},
    };
    const emit = () => {
      localStorage.setItem(key, JSON.stringify(status));
      for (const fn of listeners) fn({ ...status });
      return { ...status };
    };
    (window as any).__deliveryCalls = [];
    (window as any).__deliveryRetries = [];
    (window as any).desktop101 = {
      platform: "win32",
      status: async () => ({ version: "test", phase: "idle" }),
      subscribe: () => () => {},
      reviewDelivery: {
        status: async () => status,
        subscribe: (fn: any) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        configure: async (_secret: string) => {
          status = {
            ...status,
            configured: true,
            enabled: false,
            message: "Webhook saved encrypted on this PC. Delivery is off.",
          };
          return emit();
        },
        enable: async (enabled: boolean) => {
          status = {
            ...status,
            enabled,
            enabledSince: enabled
              ? new Date().toISOString()
              : status.enabledSince,
            message: enabled
              ? "Delivery enabled for new final completions."
              : "Delivery is off.",
          };
          return emit();
        },
        enqueue: async (b: any, s: any) => {
          if (
            !status.enabled ||
            !s?.request ||
            Date.parse(s.lockedAt) < Date.parse(status.enabledSince) ||
            status.batches[b.id]
          )
            return status;
          (window as any).__deliveryCalls.push({ bundle: b, state: s });
          status = {
            ...status,
            queued: status.queued + 1,
            batches: { ...status.batches, [b.id]: "uncertain" },
            batchKeys: { ...status.batchKeys, [b.id]: s.request.completionId },
            message:
              "Delivery outcome is uncertain. Check Discord before confirming Retry.",
          };
          return emit();
        },
        retry: async (key: string) => {
          (window as any).__deliveryRetries.push(key);
          const id = Object.keys(status.batchKeys).find(
            (id) => status.batchKeys[id] === key,
          )!;
          status = {
            ...status,
            queued: status.queued - 1,
            batches: { ...status.batches, [id]: "delivered" },
            message: "Completed ZIP delivered to Discord.",
          };
          return emit();
        },
      },
    };
  });
}
async function inbox(page: Page, bundles: any[]) {
  await page.route("**/api/verify/inbox", (r) =>
    r.fulfill({
      json: {
        state: "connected",
        reviews: bundles.map((b) => ({
          packetId: sha(b.id),
          reviewId: b.id,
          title: b.id,
          createdAt: new Date().toISOString(),
          frameCount: b.frames.length,
          bytes: Buffer.byteLength(JSON.stringify(b)),
          sha256: sha(JSON.stringify(b)),
        })),
      },
    }),
  );
  for (const b of bundles)
    await page.route(`**/api/verify/reviews/${sha(b.id)}`, (r) =>
      r.fulfill({ body: JSON.stringify(b), contentType: "application/json" }),
    );
  await page.route("**/api/verify/completions", (r) =>
    r.fulfill({ status: 503, json: { code: "OFFLINE_FIXTURE" } }),
  );
}
async function queue(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
}
async function complete(page: Page, id: string) {
  await page
    .getByLabel(`Batch ${id}`, { exact: true })
    .getByRole("button", { name: "Start batch" })
    .click();
  await page
    .getByRole("button", { name: "Save & complete batch", exact: true })
    .click();
  await expect(
    page.getByLabel(`Completed batch ${id}`, { exact: true }),
  ).toBeVisible();
}

test("private settings stay off until enablement; final completion queues once, earlier batches and announcements stay local", async ({
  page,
}) => {
  await mockBridge(page);
  const old = bundle("delivery-before-optin"),
    fresh = bundle("delivery-after-optin");
  await inbox(page, [old, fresh]);
  await queue(page);
  await complete(page, old.id);
  expect(
    await page.evaluate(() => (window as any).__deliveryCalls.length),
  ).toBe(0);
  await page
    .getByRole("button", { name: "Discord ZIPs · Off", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Completed review ZIPs" });
  await expect(
    dialog.getByText("Completed ZIP delivery is off.", { exact: true }),
  ).toBeVisible();
  await dialog
    .getByLabel("Private Discord webhook", { exact: true })
    .fill(
      "https://discord.com/api/webhooks/123456789012345678/" + "x".repeat(60),
    );
  await dialog
    .getByRole("button", { name: "Save private webhook", exact: true })
    .click();
  await expect(
    dialog.getByLabel("Private Discord webhook", { exact: true }),
  ).toHaveValue("");
  await expect(
    dialog.getByRole("button", { name: "Enable ZIP delivery", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => (window as any).__deliveryCalls.length),
  ).toBe(0);
  await dialog
    .getByRole("button", { name: "Enable ZIP delivery", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Turn off ZIP delivery", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => (window as any).__deliveryCalls.length),
  ).toBe(0);
  for (const size of [
    { width: 1280, height: 720 },
    { width: 720, height: 481 },
  ]) {
    await page.setViewportSize(size);
    await dialog
      .getByRole("button", { name: "Turn off ZIP delivery", exact: true })
      .scrollIntoViewIfNeeded();
    await expect(
      dialog.getByRole("button", {
        name: "Turn off ZIP delivery",
        exact: true,
      }),
    ).toBeInViewport();
    const box = await dialog.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(size.width);
  }
  await page.screenshot({
    path: "test-results/completed-discord-settings.png",
  });
  await dialog
    .getByRole("button", { name: "Close dialog", exact: true })
    .click();
  await complete(page, fresh.id);
  const row = page.getByLabel(`Completed batch ${fresh.id}`, { exact: true });
  await expect(
    row.getByText("Discord ZIP · Uncertain · check Discord before retrying", {
      exact: true,
    }),
  ).toBeVisible();
  const calls = await page.evaluate(() => (window as any).__deliveryCalls);
  expect(calls).toHaveLength(1);
  expect(calls[0].bundle.frames).toEqual(
    fresh.frames.map((f: any) => {
      const copy = { ...f };
      delete copy.clip;
      return copy;
    }),
  );
  expect(calls[0].bundle.annotations).toHaveLength(1);
  expect(calls[0].state.phase).toBe("completed");
  expect(calls[0].state.request.reviewId).toBe(fresh.id);
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  expect(
    await page.evaluate(() => (window as any).__deliveryCalls.length),
  ).toBe(0);
  await row
    .getByRole("button", { name: "Confirm retry Discord ZIP", exact: true })
    .click();
  await expect(
    row.getByText("Discord ZIP · Delivered", { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => (window as any).__deliveryRetries.length),
  ).toBe(1);
  for (const size of [
    { width: 1280, height: 720 },
    { width: 720, height: 481 },
  ]) {
    await page.setViewportSize(size);
    await expect(
      row.getByRole("button", { name: "Export completed ZIP", exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
  }
  await page.screenshot({
    path: "test-results/completed-discord-delivery.png",
    fullPage: true,
  });
});

test("reopening recovers a durable new completion interrupted before enqueue without altering its answers", async ({
  page,
}) => {
  await mockBridge(page);
  await inbox(page, []);
  await queue(page);
  await page
    .getByRole("button", { name: "Discord ZIPs · Off", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Completed review ZIPs" });
  await dialog
    .getByLabel("Private Discord webhook", { exact: true })
    .fill("fixture-private-input");
  await dialog
    .getByRole("button", { name: "Save private webhook", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Enable ZIP delivery", exact: true })
    .click();
  const b = bundle("delivery-interrupted"),
    time = new Date(Date.now() + 1).toISOString();
  const annotations = [
    {
      frame: b.frames[0].id,
      provenance: b.frames[0].provenance,
      revision: 1,
      savedAt: time,
      labels: {
        minions: {
          ally: { certainty: "unknown", value: null, color: "unknown" },
          enemy: { certainty: "unknown", value: null, color: "unknown" },
          unassigned: { certainty: "unknown", value: null, color: "unknown" },
        },
        garen: "unknown",
        abilities: { Q: "unknown", W: "unknown", E: "unknown", R: "unknown" },
        notes: "original recovery fixture",
      },
    },
  ];
  b.annotations = annotations;
  const request = {
    schema: 1,
    completionId: crypto.randomUUID(),
    reviewerId: crypto.randomUUID(),
    reviewId: b.id,
    packetId: sha(b.id),
    packetSha256: sha("fixture"),
    completedAt: time,
    frameCount: 1,
    annotationCount: 1,
    annotationsSha256: sha(JSON.stringify(annotations)),
  };
  await page.evaluate(
    async ({ b, request }) => {
      await new Promise<void>((resolve, reject) => {
        const r = indexedDB.open("101-verification", 1);
        r.onupgradeneeded = () => r.result.createObjectStore("reviews");
        r.onsuccess = () => {
          const db = r.result,
            tx = db.transaction("reviews", "readwrite"),
            s = tx.objectStore("reviews");
          s.put(b, `review:${b.id}`);
          s.put(
            {
              schema: 1,
              phase: "completed",
              origin: "reviewer",
              lockedAt: request.completedAt,
              request,
              packet: {
                packetId: request.packetId,
                sha256: request.packetSha256,
              },
            },
            `batch:${b.id}`,
          );
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      });
    },
    { b, request },
  );
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__deliveryCalls.length))
    .toBe(1);
  const calls = await page.evaluate(() => (window as any).__deliveryCalls);
  expect(calls[0].bundle).toEqual(b);
  expect(calls[0].state.request).toEqual(request);
});
