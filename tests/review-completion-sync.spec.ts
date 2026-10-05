import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
const source = JSON.parse(
  await readFile("tests/fixtures/verification.json", "utf8"),
);
const hash = (v: string) => createHash("sha256").update(v).digest("hex");
test("accepted exact source leaves cached Ready cards while local unsaved draft and lifecycle survive reload", async ({
  page,
}) => {
  const bundle = { ...source, id: "cross-device-test" },
    other = { ...source, id: "unrelated-test" };
  const text = JSON.stringify(bundle),
    otherText = JSON.stringify(other),
    packetId = hash(bundle.id),
    sha = hash(text);
  let accepted = false;
  const row = (b: any, t: string) => ({
    packetId: hash(b.id),
    reviewId: b.id,
    title: b.id,
    createdAt: "2026-10-05T17:00:00.000Z",
    frameCount: b.frames.length,
    bytes: Buffer.byteLength(t),
    sha256: hash(t),
  });
  const proof = {
    packetId,
    packetSha256: sha,
    completionId: randomUUID(),
    archiveSha256: "d".repeat(64),
    acceptedAt: "2026-10-05T17:17:32.020Z",
    frameCount: bundle.frames.length,
    annotationCount: bundle.frames.length,
  };
  await page.route("**/api/verify/inbox", (r) =>
    r.fulfill({
      json: {
        state: "connected",
        reviews: [
          { ...row(bundle, text), ...(accepted ? { accepted: proof } : {}) },
          row(other, otherText),
        ],
      },
    }),
  );
  await page.route("**/api/verify/reviews/*", (r) =>
    r.fulfill({
      body: r.request().url().endsWith(packetId) ? text : otherText,
      contentType: "application/json",
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  const card = page.getByRole("article", {
    name: "Batch " + bundle.id,
    exact: true,
  });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Start batch" }).click();
  await page.locator(".verify-notes summary").click();
  await page
    .getByLabel("Review notes", { exact: true })
    .fill("Keep this unsaved local draft");
  accepted = true;
  await expect(page.locator(".verify-badge")).toContainText("Completed on phone/Mac",{timeout:20000});
  await page.getByRole("button",{name:"All batches",exact:true}).click();
  await expect(
    page.getByRole("article", {
      name: "Completed batch " + bundle.id,
      exact: true,
    }),
  ).toBeVisible({ timeout: 20000 });
  await expect(card).toHaveCount(0);
  await expect(
    page.getByRole("article", { name: "Batch " + other.id, exact: true }),
  ).toBeVisible();
  const history = page.getByRole("article", {
    name: "Completed batch " + bundle.id,
    exact: true,
  });
  await expect(history).toContainText("Completed on phone/Mac");
  await expect(
    history.getByRole("button", { name: "Export completed ZIP" }),
  ).toHaveCount(0);
  const check = () =>
    page.evaluate(async (id) => {
      const keys = Object.keys(localStorage).filter(
        (k) => k.includes("-draft:") && k.includes(id),
      );
      const drafts = keys.map((k) => JSON.parse(localStorage.getItem(k)!));
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open("101-verification", 1);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      const get = (key: string) =>
        new Promise<any>((resolve) => {
          const r = db.transaction("reviews").objectStore("reviews").get(key);
          r.onsuccess = () => resolve(r.result);
        });
      const b = await get("review:" + id),
        state = await get("batch:" + id),
        external = await get("accepted:" + id);
      db.close();
      return { drafts, annotations: b.annotations, state, external };
    }, bundle.id);
  const saved = await check();
  expect(saved.drafts[0].labels.notes).toBe("Keep this unsaved local draft");
  expect(saved.annotations).toHaveLength(0);
  expect(saved.state.phase).toBe("active");
  expect(saved.external).toEqual(proof);
  await page.reload();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(history).toBeVisible();
  await expect(card).toHaveCount(0);
  expect(await check()).toEqual(saved);
});
test("mismatched accepted packet hash never completes the downloaded source", async ({
  page,
}) => {
  const bundle = { ...source, id: "mismatched-acceptance-test" },
    text = JSON.stringify(bundle),
    packetId = hash(bundle.id);
  await page.route("**/api/verify/inbox", (r) =>
    r.fulfill({
      json: {
        state: "connected",
        reviews: [
          {
            packetId,
            reviewId: bundle.id,
            title: bundle.id,
            createdAt: "2026-10-05T17:00:00.000Z",
            frameCount: bundle.frames.length,
            bytes: Buffer.byteLength(text),
            sha256: hash(text),
            accepted: {
              packetId,
              packetSha256: "e".repeat(64),
              completionId: randomUUID(),
              archiveSha256: "d".repeat(64),
              acceptedAt: "2026-10-05T17:17:32.020Z",
              frameCount: bundle.frames.length,
              annotationCount: 10,
            },
          },
        ],
      },
    }),
  );
  await page.route("**/api/verify/reviews/*", (r) =>
    r.fulfill({ body: text, contentType: "application/json" }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(
    page.getByRole("article", { name: "Batch " + bundle.id, exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("article", {
      name: "Completed batch " + bundle.id,
      exact: true,
    }),
  ).toHaveCount(0);
});
