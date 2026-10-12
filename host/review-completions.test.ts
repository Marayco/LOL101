import { it, expect } from "vitest";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { ReviewInbox } from "./review-inbox";
import { ReviewCompletionLog } from "./review-completions";
it("completion logs are durable, idempotent under concurrency and reject source/conflicting receipts", async () => {
  const root = await mkdtemp(join(tmpdir(), "101-completion-"));
  try {
    const inbox = new ReviewInbox(join(root, "inbox"));
    const fixture = JSON.parse(
      await readFile("tests/fixtures/verification.json", "utf8"),
    );
    const packet = await inbox.enqueue(fixture);
    const log = new ReviewCompletionLog(join(root, "completions"), inbox);
    const request = {
      schema: 1,
      completionId: randomUUID(),
      reviewId: fixture.id,
      packetId: packet.packetId,
      packetSha256: packet.sha256,
      reviewerId: randomUUID(),
      completedAt: "2026-10-04T22:00:00.000Z",
      frameCount: fixture.frames.length,
      annotationCount: fixture.frames.length,
      annotationsSha256: "a".repeat(64),
    };
    const receipts = await Promise.all(
      Array.from({ length: 5 }, () => log.record(request)),
    );
    expect(
      receipts.every((r) => JSON.stringify(r) === JSON.stringify(receipts[0])),
    ).toBe(true);
    expect(
      await new ReviewCompletionLog(join(root, "completions"), inbox).record(
        request,
      ),
    ).toEqual(receipts[0]);
    expect(await readdir(join(root, "completions"))).toHaveLength(1);
    for (const update of [
      { packetSha256: "b".repeat(64) },
      { reviewId: "other" },
      { frameCount: 1 },
      { annotationCount: 1 },
      { completionId: randomUUID() },
      { annotationsSha256: "b".repeat(64) },
    ])
      await expect(log.record({ ...request, ...update })).rejects.toMatchObject(
        { status: 409 },
      );
    const file = (await readdir(join(root, "completions")))[0];
    const preserved = await readFile(join(root, "completions", file));
    await expect(log.record({ ...request, annotations: [] })).rejects.toThrow();
    expect(await readFile(join(root, "completions", file))).toEqual(preserved);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("refuses a symlink completion directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "101-completion-link-"));
  try {
    const inbox = new ReviewInbox(join(root, "inbox"));
    const fixture = JSON.parse(
      await readFile("tests/fixtures/verification.json", "utf8"),
    );
    const packet = await inbox.enqueue(fixture);
    await mkdir(join(root, "outside"));
    await symlink(join(root, "outside"), join(root, "completions"), process.platform === "win32" ? "junction" : "dir");
    await expect(
      new ReviewCompletionLog(join(root, "completions"), inbox).record({
        schema: 1,
        completionId: randomUUID(),
        reviewId: fixture.id,
        packetId: packet.packetId,
        packetSha256: packet.sha256,
        reviewerId: randomUUID(),
        completedAt: "2026-10-04T22:00:00.000Z",
        frameCount: fixture.frames.length,
        annotationCount: fixture.frames.length,
        annotationsSha256: "a".repeat(64),
      }),
    ).rejects.toThrow("Private completion directory");
    expect(await readdir(join(root, "outside"))).toHaveLength(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
