import { test, expect } from "@playwright/test";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes, randomUUID, X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createReviewHost } from "../host/review-server";
import { createPlayerServer } from "../host/player-server";
import { ReviewInbox } from "../host/review-inbox";
import {
  annotate,
  unknownLabels,
  verificationBundleSchema,
} from "../shared/verification";
import { annotationDigest } from "../shared/verification-batch";
import type { Pairing } from "../host/security";

test("explicit completed ZIP sync reaches pinned Host, survives lost acceptance/reload and stores one unchanged dataset", async ({
  page,
}) => {
  const root = await mkdtemp(join(tmpdir(), "101-sync-e2e-")),
    hostDir = join(root, "host");
  await mkdir(hostDir);
  const certFile = join(hostDir, "host.pem"),
    keyFile = join(hostDir, "host-key.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-sha256",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      keyFile,
      "-out",
      certFile,
    ],
    { stdio: "ignore" },
  );
  const config = {
    hostId: randomUUID(),
    playerToken: randomBytes(32).toString("hex"),
    operatorToken: randomBytes(32).toString("hex"),
    certFile,
    keyFile,
  };
  await writeFile(join(hostDir, "config.json"), JSON.stringify(config));
  const source = verificationBundleSchema.parse(
    JSON.parse(await readFile("tests/fixtures/verification.json", "utf8")),
  );
  const inbox = new ReviewInbox(join(root, "bot/verification/inbox")),
    packet = await inbox.enqueue(source);
  const server = await createReviewHost("127.0.0.1", {
    root,
    port: 0,
    discoveryPort: false,
  });
  const certificate = await readFile(certFile, "utf8"),
    pair: Pairing = {
      version: 1,
      url: `https://127.0.0.1:${(server.address() as any).port}`,
      token: config.playerToken,
      certificate,
      fingerprint: new X509Certificate(certificate).fingerprint256
        .replaceAll(":", "")
        .toLowerCase(),
    };
  const profile = join(root, "profile");
  await mkdir(join(profile, "player"), { recursive: true });
  await writeFile(join(profile, "player/pairing.json"), JSON.stringify(pair));
  const gateway = await createPlayerServer("Player", 0, false, undefined, {
    dataDir: profile,
    assetsDir: resolve("dist"),
  });
  const url = `http://127.0.0.1:${(gateway.server.address() as any).port}`;
  try {
    await page.addInitScript(() => {
      (window as any).desktop101 = {
        platform: "win32",
        status: async () => ({ version: "test", phase: "idle" }),
        subscribe: () => () => {},
      };
    });
    await page.goto(url);
    await page.getByRole("button", { name: "Verify", exact: true }).click();
    let completed = source;
    for (const frame of source.frames)
      completed = annotate(
        completed,
        frame.id,
        { ...unknownLabels(), garen: "visible" },
        "2026-10-05T01:00:00.000Z",
      );
    completed = annotate(
      completed,
      source.frames[0].id,
      { ...unknownLabels(), notes: "original historical revision" },
      "2026-10-05T01:01:00.000Z",
    );
    const request = {
      schema: 1,
      completionId: randomUUID(),
      reviewId: source.id,
      packetId: packet.packetId,
      packetSha256: packet.sha256,
      reviewerId: randomUUID(),
      completedAt: "2026-10-05T01:02:00.000Z",
      frameCount: source.frames.length,
      annotationCount: completed.annotations.length,
      annotationsSha256: await annotationDigest(completed),
    };
    await page.evaluate(
      async ({ b, r, packet }) => {
        await new Promise<void>((resolve, reject) => {
          const open = indexedDB.open("101-verification", 1);
          open.onupgradeneeded = () => open.result.createObjectStore("reviews");
          open.onsuccess = () => {
            const db = open.result,
              tx = db.transaction("reviews", "readwrite"),
              s = tx.objectStore("reviews");
            s.put(b, `review:${b.id}`);
            s.put(
              {
                schema: 1,
                phase: "completed",
                origin: "reviewer",
                lockedAt: r.completedAt,
                request: r,
                packet: { packetId: packet.packetId, sha256: packet.sha256 },
              },
              `batch:${b.id}`,
            );
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
          };
          open.onerror = () => reject(open.error);
        });
      },
      { b: completed, r: request, packet },
    );
    await page.reload();
    await page.getByRole("button", { name: "Verify", exact: true }).click();
    const row = page.getByRole("article", {
      name: `Completed batch ${source.id}`,
    });
    await expect(
      row.getByRole("button", { name: "Sync answers to Mac", exact: true }),
    ).toBeVisible();
    // An existing locked batch is never sent until its explicit action.
    expect(await readdir(join(root, "bot/verification"))).not.toContain(
      "completed-datasets",
    );
    const bodies: string[] = [];
    await page.route("**/api/verify/datasets", async (route) => {
      bodies.push(route.request().postData()!);
      const response = await route.fetch();
      if (bodies.length === 1) {
        expect(response.status()).toBe(200);
        await route.fulfill({
          status: 503,
          body: JSON.stringify({ code: "LOST_TEST_ACK" }),
        });
      } else if (bodies.length === 2) {
        const reply = await response.json();
        await route.fulfill({
          response,
          json: { ...reply, zipSha256: "a".repeat(64) },
        });
      } else await route.fulfill({ response });
    });
    await row
      .getByRole("button", { name: "Sync answers to Mac", exact: true })
      .click();
    await expect(
      row.getByText(/Pending · Mac acceptance unavailable/),
    ).toBeVisible();
    const datasetsDir = join(root, "bot/verification/completed-datasets"),
      dirs = await readdir(datasetsDir);
    expect(dirs).toHaveLength(1);
    const zip = await readFile(
      join(datasetsDir, dirs[0], "completed-review.zip"),
    );
    await page.reload();
    await page.getByRole("button", { name: "Verify", exact: true }).click();
    await row.getByRole("button", { name: "Retry sync", exact: true }).click();
    await expect(
      row.getByText(/Pending · Mac acceptance unavailable/),
    ).toBeVisible();
    // A mismatched receipt is never enough to claim Mac data availability.
    await expect(
      row.getByRole("button", { name: "Accepted on Mac", exact: true }),
    ).toHaveCount(0);
    await row.getByRole("button", { name: "Retry sync", exact: true }).click();
    await expect(row.getByText(/Accepted on Mac · answers/)).toBeVisible();
    await expect(
      row.getByRole("button", { name: "Accepted on Mac", exact: true }),
    ).toBeDisabled();
    expect(bodies).toHaveLength(3);
    for (const size of [
      { width: 1280, height: 720 },
      { width: 720, height: 481 },
    ]) {
      await page.setViewportSize(size);
      await row
        .getByRole("button", { name: "Export completed ZIP", exact: true })
        .scrollIntoViewIfNeeded();
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(1);
      await expect(
        row.getByRole("button", { name: "View saved frames", exact: true }),
      ).toBeVisible();
    }
    expect(bodies[1]).toBe(bodies[0]);
    expect(bodies[2]).toBe(bodies[0]);
    expect(await readdir(datasetsDir)).toEqual(dirs);
    expect(
      await readFile(join(datasetsDir, dirs[0], "completed-review.zip")),
    ).toEqual(zip);
    const local = await page.evaluate(
      async (id) =>
        new Promise<any>((resolve, reject) => {
          const r = indexedDB.open("101-verification", 1);
          r.onsuccess = () => {
            const db = r.result,
              s = db.transaction("reviews").objectStore("reviews"),
              q = s.get(`review:${id}`);
            q.onsuccess = () => {
              resolve(q.result);
              db.close();
            };
            q.onerror = () => reject(q.error);
          };
          r.onerror = () => reject(r.error);
        }),
      source.id,
    );
    expect(local).toEqual(completed);
    await page.reload();
    await page.getByRole("button", { name: "Verify", exact: true }).click();
    await expect(
      row.getByRole("button", { name: "Accepted on Mac", exact: true }),
    ).toBeDisabled();
    expect(bodies).toHaveLength(3);
    const unauthorized = await fetch(url + "/api/verify/datasets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: bodies[0],
    });
    expect(unauthorized.status).toBe(403);
  } finally {
    // End the app's polling requests before waiting for its fixture gateway.
    await page.close();
    await new Promise<void>((done) => gateway.server.close(() => done()));
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
