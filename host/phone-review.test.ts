import { it, expect } from "vitest";
import { mkdtemp, readFile, rm, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import https from "node:https";
import { createHash, randomUUID } from "node:crypto";
import { chromium, type Page, type CDPSession } from "@playwright/test";
import { verificationBundleSchema } from "../shared/verification";
import { selectedRegionReview } from "../shared/region-review";
import { ReviewInbox } from "./review-inbox";
import { createPhoneReview } from "./phone-review";
import { reviewCatalog } from "./review-catalog";
import { ReviewCompletionLog } from "./review-completions";
import { CompletedDatasets } from "./completed-datasets";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "101-phone-test-"));
  const cert = join(root, "cert.pem"),
    key = join(root, "key.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  );
  const source = verificationBundleSchema.parse(
    JSON.parse(await readFile("tests/fixtures/verification.json", "utf8")),
  );
  const bundle = selectedRegionReview(source, {
    id: "phone-test-only",
    title: "Phone test",
    createdAt: "2026-10-05T15:00:00.000Z",
    frames: source.frames.slice(0, 2).map((f) => ({
      frame: f.id,
      regionReview: {
        schema: 1,
        coverage: "partial_candidates",
        coordinateSpace: "normalized_original_image",
        imageSha256: f.provenance.imageSha256,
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
            x: 0.6,
            y: 0.3,
            width: 0.1,
            height: 0.1,
            selectionReason: "unresolved_candidate",
          },
        ],
      },
    })),
  });
  await new ReviewInbox(join(root, "bot/verification/inbox")).enqueue(bundle);
  return { root, bundle, cert: await readFile(cert), key: await readFile(key) };
}
function request(
  origin: string,
  path: string,
  body?: unknown,
  cookie?: string,
  headers: Record<string, string> = {},
) {
  return new Promise<{
    status: number;
    headers: import("node:http").IncomingHttpHeaders;
    data: any;
  }>((resolve, reject) => {
    const req = https.request(
      origin + path,
      {
        rejectUnauthorized: false,
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(body === undefined
            ? {}
            : {
                Origin: origin,
                "X-101-Review": "phone-v1",
                "Content-Type": "application/json",
              }),
          ...(cookie ? { Cookie: cookie } : {}),
          ...headers,
        },
      },
      (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => {
          let data;
          try {
            data = JSON.parse(text);
          } catch {
            data = text;
          }
          resolve({ status: res.statusCode!, headers: res.headers, data });
        });
      },
    );
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
it("limits capability scope, expires, validates origin and idempotently saves/completes original media", async () => {
  const f = await fixture();
  let clock = Date.now();
  const s = await createPhoneReview({
    ...f,
    reviewId: f.bundle.id,
    listen: "127.0.0.1",
    port: 0,
    ttlMs: 60000,
    now: () => clock,
  });
  try {
    const url = new URL(s.link),
      origin = url.origin,
      code = url.hash.slice(1);
    expect((await request(origin, "/image/0")).status).toBe(401);
    expect(
      (await request(origin, "/bootstrap", { code: "wrong" })).status,
    ).toBe(401);
    expect(
      (
        await request(origin, "/bootstrap", { code }, undefined, {
          Origin: "https://other.invalid",
        })
      ).status,
    ).toBe(403);
    const login = await request(origin, "/bootstrap", { code });
    expect(login.status).toBe(200);
    const cookie = login.headers["set-cookie"]![0].split(";")[0];
    expect(login.headers["set-cookie"]![0]).toContain("HttpOnly");
    expect((await request(origin, "/bootstrap", { code })).status).toBe(401);
    for (const path of [
      "/v1/status",
      "/api/teaching/start",
      "/image/3",
      "/../host/config.json",
    ])
      expect((await request(origin, path, undefined, cookie)).status).toBe(404);
    expect(
      (await request(origin, "/state?code=" + code, undefined, cookie)).status,
    ).toBe(404);
    expect((await request(origin, "/complete", {}, cookie)).status).toBe(409);
    const outside = {
      frameId: "other",
      regionId: "candidate-1",
      classification: "skipped",
      operationId: randomUUID(),
      version: 0,
    };
    expect((await request(origin, "/answer", outside, cookie)).status).toBe(
      409,
    );
    let state = login.data;
    for (const frame of state.frames)
      for (const region of frame.regions) {
        const answer = {
          frameId: frame.id,
          regionId: region.id,
          classification: "skipped",
          operationId: randomUUID(),
          version: state.version,
        };
        const saved = await request(origin, "/answer", answer, cookie);
        expect(saved.status).toBe(200);
        state = saved.data;
        expect(
          (await request(origin, "/answer", answer, cookie)).data.version,
        ).toBe(state.version);
        expect(
          (
            await request(
              origin,
              "/answer",
              { ...answer, classification: "not_minion" },
              cookie,
            )
          ).status,
        ).toBe(409);
      }
    expect(state.version).toBe(4);
    expect(
      (await request(origin, "/complete", {}, cookie)).data.completed,
    ).toBe(true);
    expect(
      (await request(origin, "/complete", {}, cookie)).data.completed,
    ).toBe(true);
    expect(
      (await readdir(join(f.root, "bot/verification/completed-datasets")))
        .length,
    ).toBe(1);
    const inbox = new ReviewInbox(join(f.root, "bot/verification/inbox"));
    const inspected = new CompletedDatasets(
      join(f.root, "bot/verification/completed-datasets"),
      inbox,
      new ReviewCompletionLog(
        join(f.root, "bot/verification/completions"),
        inbox,
      ),
    );
    const catalog = await reviewCatalog(inbox, inspected);
    expect((await reviewCatalog(inbox, inspected))[0].accepted).toEqual(
      catalog[0].accepted,
    );
    expect(catalog[0].accepted).toMatchObject({
      packetId: catalog[0].packetId,
      packetSha256: catalog[0].sha256,
      frameCount: 2,
      annotationCount: 4,
    });
    expect((await inbox.packet(catalog[0].packetId)).annotations).toHaveLength(
      0,
    );
    const archiveDir = (
      await readdir(join(f.root, "bot/verification/completed-datasets"))
    )[0];
    const archive = join(
      f.root,
      "bot/verification/completed-datasets",
      archiveDir,
      "completed-review.zip",
    );
    const bytes = await readFile(archive);
    await writeFile(archive, Buffer.concat([bytes, Buffer.from("changed")]));
    expect((await reviewCatalog(inbox, inspected))[0].accepted).toBeUndefined();
    await writeFile(archive, bytes);
    const sourceFile = join(inbox.root, catalog[0].packetId + ".json"),
      metaFile = join(inbox.root, catalog[0].packetId + ".meta.json");
    const originalBytes = await readFile(sourceFile),
      originalMeta = await readFile(metaFile);
    const changed = JSON.parse(originalBytes.toString());
    changed.sourceCommit = "b".repeat(40);
    const changedBytes = Buffer.from(JSON.stringify(changed)),
      meta = JSON.parse(originalMeta.toString());
    meta.sha256 = createHash("sha256").update(changedBytes).digest("hex");
    meta.bytes = changedBytes.length;
    await writeFile(sourceFile, changedBytes);
    await writeFile(metaFile, JSON.stringify(meta));
    expect((await reviewCatalog(inbox, inspected))[0].accepted).toBeUndefined();
    await writeFile(sourceFile, originalBytes);
    await writeFile(metaFile, originalMeta);
    clock += 60001;
    expect((await request(origin, "/state", undefined, cookie)).status).toBe(
      410,
    );
  } finally {
    await s.close();
    await rm(f.root, { recursive: true, force: true });
  }
}, 20000);

async function touchReview(
  check: (page: Page, cdp: CDPSession) => Promise<void>,
) {
  const f = await fixture();
  const s = await createPhoneReview({
    ...f,
    reviewId: f.bundle.id,
    listen: "127.0.0.1",
    port: 0,
  });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();
    await page.goto(s.link);
    await page
      .getByRole("button", { name: "Friendly minion", exact: true })
      .waitFor();
    await check(page, await context.newCDPSession(page));
  } finally {
    await browser.close();
    await s.close();
    await rm(f.root, { recursive: true, force: true });
  }
}
async function touchArea(page: Page) {
  await page.locator("#viewport").scrollIntoViewIfNeeded();
  const box = (await page.locator("#viewport").boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + 100, width: box.width };
}
async function pinch(
  cdp: CDPSession,
  a: Awaited<ReturnType<typeof touchArea>>,
  end = true,
) {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [
      { x: a.x - 40, y: a.y, id: 1 },
      { x: a.x + 40, y: a.y, id: 2 },
    ],
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [
      { x: a.x - 100, y: a.y, id: 1 },
      { x: a.x + 100, y: a.y, id: 2 },
    ],
  });
  if (end)
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
}
async function fastPan(
  cdp: CDPSession,
  a: Awaited<ReturnType<typeof touchArea>>,
) {
  // Keep the original rapid drag: slowing it would hide the missing-click bug.
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: a.x, y: a.y, id: 3 }],
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: a.x - 70, y: a.y, id: 3 }],
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
}
const canvasWidth = (page: Page) =>
  page.locator("#canvas").evaluate((e) => e.getBoundingClientRect().width);
const saved = (page: Page) =>
  expect
    .poll(() => page.locator("#status").textContent(), { timeout: 3000 })
    .toMatch(/^Saved on Mac/);

it("first taps after rapid repeated phone gestures save once while navigation and keyboard controls stay explicit", async () => {
  await touchReview(async (page, cdp) => {
    const answers: string[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/answer")) answers.push(r.postData()!);
    });
    await page
      .getByRole("button", { name: "Friendly minion", exact: true })
      .tap();
    await saved(page);
    await fastPan(cdp, await touchArea(page));
    await page.getByRole("button", { name: "Enemy minion", exact: true }).tap();
    await saved(page);
    expect(answers).toHaveLength(2);
    for (const name of ["Friendly minion", "Not a minion", "Skip this box"]) {
      const a = await touchArea(page);
      await pinch(cdp, a);
      expect(await canvasWidth(page)).toBeGreaterThan(a.width * 2);
      const before = await page
        .locator("#viewport")
        .evaluate((e) => e.scrollLeft);
      await fastPan(cdp, a);
      expect(
        await page.locator("#viewport").evaluate((e) => e.scrollLeft),
      ).toBeGreaterThan(before);
      await page.getByRole("button", { name, exact: true }).tap();
      await saved(page);
    }
    expect(answers).toHaveLength(5);
    await page.getByRole("button", { name: "Fit image", exact: true }).tap();
    expect(await canvasWidth(page)).toBeLessThan(400);
    await page.getByRole("button", { name: "Next", exact: true }).tap();
    expect(await page.locator("#progress").textContent()).toBe("Box 2 of 4");
    await page.getByRole("button", { name: "Previous", exact: true }).tap();
    expect(await page.locator("#progress").textContent()).toBe("Box 1 of 4");
    await page
      .getByRole("button", { name: "Friendly minion", exact: true })
      .press("Enter");
    await saved(page);
    expect(answers).toHaveLength(6);
    expect(new Set(answers.map((v) => JSON.parse(v).operationId)).size).toBe(6);
  });
}, 15000);

it.each(["cancel", "lost_capture", "blur", "fit", "next"])(
  "phone %s interrupts a gesture without applying late motion to the current frame",
  async (interruption) => {
    await touchReview(async (page, cdp) => {
      let answers = 0;
      page.on("request", (r) => {
        if (r.url().endsWith("/answer")) answers++;
      });
      await page.locator("#viewport").evaluate((v) => {
        (window as any).capturedIds = [];
        v.addEventListener("pointerdown", (e) =>
          (window as any).capturedIds.push((e as PointerEvent).pointerId),
        );
      });
      const a = await touchArea(page);
      await pinch(cdp, a, false);
      expect(await canvasWidth(page)).toBeGreaterThan(a.width * 2);
      const firstId = await page.evaluate(() => (window as any).capturedIds[0]);
      if (interruption === "cancel")
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchCancel",
          touchPoints: [],
        });
      else if (interruption === "lost_capture")
        await page
          .locator("#viewport")
          .evaluate((v, id) => v.releasePointerCapture(id), firstId);
      else if (interruption === "blur")
        await page.evaluate(() => window.dispatchEvent(new Event("blur")));
      else
        await page
          .getByRole("button", {
            name: interruption === "fit" ? "Fit image" : "Next",
            exact: true,
          })
          .press("Enter");
      const expected = await canvasWidth(page);
      if (interruption === "cancel") {
        await page
          .locator("#viewport")
          .dispatchEvent("pointermove", {
            pointerId: firstId,
            clientX: a.x - 120,
            clientY: a.y,
          });
      } else {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [
            { x: a.x - 120, y: a.y, id: 1 },
            { x: a.x + 120, y: a.y, id: 2 },
          ],
        });
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
      }
      expect(await canvasWidth(page)).toBeCloseTo(expected, 1);
      if (interruption === "fit" || interruption === "next")
        expect(expected).toBeLessThan(400);
      if (interruption === "next")
        expect(await page.locator("#progress").textContent()).toBe(
          "Box 2 of 4",
        );
      expect(answers).toBe(0);
      await pinch(cdp, await touchArea(page));
      expect(await canvasWidth(page)).toBeGreaterThan(expected + 10);
      await page
        .getByRole("button", { name: "Friendly minion", exact: true })
        .tap();
      await saved(page);
      expect(answers).toBe(1);
    });
  },
  12000,
);

it("mobile touch pinch/pan preserves boxes and reload resumes saved answers before accepted completion", async () => {
  const f = await fixture(),
    s = await createPhoneReview({
      ...f,
      reviewId: f.bundle.id,
      listen: "127.0.0.1",
      port: 0,
    });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();
    await page.goto(s.link);
    await page
      .getByRole("button", { name: "Friendly minion", exact: true })
      .waitFor();
    expect(new URL(page.url()).hash).toBe("");
    const box = await page.locator("#viewport").boundingBox();
    if (!box) throw Error("Missing viewport");
    const cdp = await context.newCDPSession(page),
      x = box.x + box.width / 2,
      y = box.y + 100;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [
        { x: x - 40, y, id: 1 },
        { x: x + 40, y, id: 2 },
      ],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        { x: x - 100, y, id: 1 },
        { x: x + 100, y, id: 2 },
      ],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    expect(
      await page
        .locator("#canvas")
        .evaluate((e) => e.getBoundingClientRect().width),
    ).toBeGreaterThan(box.width * 2);
    const before = await page
      .locator("#viewport")
      .evaluate((e) => e.scrollLeft);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y, id: 3 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: x - 70, y, id: 3 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    expect(
      await page.locator("#viewport").evaluate((e) => e.scrollLeft),
    ).toBeGreaterThan(before);
    await page
      .getByRole("button", { name: "Friendly minion", exact: true })
      .tap();
    await page.waitForFunction(() =>
      document
        .getElementById("status")
        ?.textContent?.startsWith("Saved on Mac"),
    );
    await page.reload();
    await page.waitForFunction(
      () => document.getElementById("progress")?.textContent === "Box 2 of 4",
    );
    for (let i = 0; i < 3; i++) {
      await page
        .getByRole("button", { name: "Skip this box", exact: true })
        .tap();
      await page.waitForFunction(() =>
        document
          .getElementById("status")
          ?.textContent?.startsWith("Saved on Mac"),
      );
      if (i < 2)
        await page.getByRole("button", { name: "Next", exact: true }).tap();
    }
    await page
      .getByRole("button", { name: "Complete and save on Mac", exact: true })
      .tap();
    await page
      .getByRole("button", {
        name: "Completed and accepted on Mac",
        exact: true,
      })
      .waitFor();
    expect(
      (await readdir(join(f.root, "bot/verification/completed-datasets")))
        .length,
    ).toBe(1);
    await context.close();
  } finally {
    await browser.close();
    await s.close();
    await rm(f.root, { recursive: true, force: true });
  }
}, 30000);
