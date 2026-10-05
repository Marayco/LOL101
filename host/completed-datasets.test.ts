import { test, expect, vi } from "vitest";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  mkdir,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { DATASET_BODY_LIMIT } from "../shared/completed-dataset";
import { randomUUID, createHash } from "node:crypto";
import {
  completedReviewZip,
  COMPLETED_ZIP_LIMIT,
} from "../shared/verification-zip";
import {
  annotate,
  unknownLabels,
  verificationBundleSchema,
  validateMediaHeader,
} from "../shared/verification";
import {
  annotationDigest,
  type BatchState,
} from "../shared/verification-batch";
import { CompletedDatasets } from "./completed-datasets";
import { ReviewInbox } from "./review-inbox";
import { ReviewCompletionLog } from "./review-completions";
const digest = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const upload = (zip: Uint8Array) => ({
  schema: 1,
  zipSha256: digest(zip),
  zipBase64: Buffer.from(zip).toString("base64"),
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "101-dataset-")),
    inbox = new ReviewInbox(join(root, "inbox"));
  const original = verificationBundleSchema.parse(
    JSON.parse(await readFile("tests/fixtures/verification.json", "utf8")),
  );
  const packet = await inbox.enqueue(original);
  let bundle = original;
  for (const frame of original.frames) {
    const labels = unknownLabels(),
      dimensions = validateMediaHeader(
        frame.image,
        Uint8Array.from(Buffer.from(frame.image.split(",")[1], "base64")),
      )!;
    labels.minions.ally = { certainty: "counted", value: 0, color: "blue" };
    labels.garen = "visible";
    labels.localization = {
      schema: 1,
      coordinateSpace: "normalized_original_image",
      coverage: "partial",
      ...dimensions,
      points: [
        {
          id: randomUUID(),
          target: "garen",
          anchor: "health_bar_center",
          x: 0.42,
          y: 0.31,
        },
      ],
    };
    bundle = annotate(bundle, frame.id, labels, "2026-10-05T00:00:00.000Z", {
      reviewedMedia: "frame_only",
    });
  }
  // Preserve a revision, explicit uncertainty, old color and raw answer text.
  bundle = annotate(
    bundle,
    bundle.frames[0].id,
    { ...bundle.annotations[0].labels, notes: "historical answer\nunchanged" },
    "2026-10-05T00:01:00.000Z",
  );
  const clipFrame = bundle.frames.find((f) => f.clip);
  if (clipFrame)
    bundle = annotate(
      bundle,
      clipFrame.id,
      {
        ...unknownLabels(),
        abilities: { Q: "observed", W: "unknown", E: "unknown", R: "unknown" },
      },
      "2026-10-05T00:01:30.000Z",
      { reviewedMedia: "frame_and_clip", answeredFields: ["abilities.Q"] },
    );
  const request = {
    schema: 1 as const,
    completionId: randomUUID(),
    reviewId: bundle.id,
    packetId: packet.packetId,
    packetSha256: packet.sha256,
    reviewerId: randomUUID(),
    completedAt: "2026-10-05T00:02:00.000Z",
    frameCount: bundle.frames.length,
    annotationCount: bundle.annotations.length,
    annotationsSha256: await annotationDigest(bundle),
  };
  const state: BatchState = {
    schema: 1,
    phase: "completed",
    origin: "reviewer",
    packet: { packetId: packet.packetId, sha256: packet.sha256 },
    lockedAt: request.completedAt,
    request,
  };
  const completions = new ReviewCompletionLog(join(root, "completions"), inbox),
    store = new CompletedDatasets(join(root, "datasets"), inbox, completions);
  return {
    root,
    inbox,
    completions,
    store,
    bundle,
    original,
    state,
    request,
    zip: completedReviewZip(bundle, state),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

test("real-shaped locked ZIPs are atomic, immutable, concurrent/restart-idempotent and preserve all revisions/points", async () => {
  const f = await fixture();
  try {
    const before = JSON.stringify(f.bundle),
      receipts = await Promise.all(
        Array.from({ length: 4 }, () => f.store.accept(upload(f.zip))),
      );
    expect(
      receipts.every((r) => JSON.stringify(r) === JSON.stringify(receipts[0])),
    ).toBe(true);
    expect(
      await new CompletedDatasets(f.store.root, f.inbox, f.completions).accept(
        upload(f.zip),
      ),
    ).toEqual(receipts[0]);
    const dirs = await readdir(f.store.root);
    expect(dirs).toHaveLength(1);
    const archive = await readFile(
      join(f.store.root, dirs[0], "completed-review.zip"),
    );
    expect(archive).toEqual(Buffer.from(f.zip));
    expect(receipts[0]).toMatchObject({
      annotationsSha256: f.request.annotationsSha256,
      annotationCount: f.bundle.annotations.length,
    });
    const conflict = structuredClone(f.bundle);
    conflict.annotations[0].labels.notes = "different";
    const state = {
      ...f.state,
      request: {
        ...f.request,
        completionId: randomUUID(),
        annotationsSha256: await annotationDigest(conflict),
      },
    };
    await expect(
      f.store.accept(upload(completedReviewZip(conflict, state))),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      await readFile(join(f.store.root, dirs[0], "completed-review.zip")),
    ).toEqual(archive);
    expect(JSON.stringify(f.bundle)).toBe(before);
  } finally {
    await f.cleanup();
  }
});

test("rejects malformed ZIPs, traversal, unsupported compression, CRC/central corruption, extra entries and oversized bytes", async () => {
  const f = await fixture();
  try {
    const altered = (fn: (b: Buffer) => void) => {
      const b = Buffer.from(f.zip);
      fn(b);
      return b;
    };
    const archives = [
      f.zip.slice(0, -1),
      Buffer.concat([f.zip, Buffer.from("trailing")]),
      altered((b) => b.writeUInt16LE(8, 8)),
      altered((b) => b.writeUInt16LE(1, 6)),
      altered((b) => {
        b[14] ^= 1;
      }),
      altered((b) => {
        b[b.length - 6] ^= 1;
      }),
      altered((b) => {
        const i = b.indexOf("stills/frame-");
        b.write("../bad/frame-", i);
      }),
      altered((b) => {
        b.writeUInt32LE(0xffffffff, 18);
      }),
      Buffer.alloc(COMPLETED_ZIP_LIMIT + 1),
    ];
    for (const archive of archives)
      await expect(f.store.accept(upload(archive))).rejects.toThrow();
    await expect(
      f.store.accept({ ...upload(f.zip), zipSha256: "a".repeat(64) }),
    ).rejects.toThrow();
    await expect(
      f.store.accept({
        ...upload(f.zip),
        zipBase64: upload(f.zip).zipBase64 + "=",
      }),
    ).rejects.toThrow();
    expect(await readdir(f.root)).not.toContain("datasets");
  } finally {
    await f.cleanup();
  }
});

test("requires exact frame/source/digest/completion identity and never invents missing labels", async () => {
  const f = await fixture();
  try {
    const altered = structuredClone(f.bundle);
    altered.annotations[0].labels.garen = "absent";
    await expect(
      f.store.accept(upload(completedReviewZip(altered, f.state))),
    ).rejects.toThrow();
    for (const state of [
      { ...f.state, request: { ...f.request, packetSha256: "a".repeat(64) } },
      { ...f.state, origin: "legacy" as const, request: undefined },
      { ...f.state, packet: undefined },
    ])
      await expect(
        f.store.accept(upload(completedReviewZip(f.bundle, state))),
      ).rejects.toThrow();
    const other = structuredClone(f.bundle);
    other.frames[0].provenance.sourceFile = "different.png";
    for (const a of other.annotations.filter(
      (a) => a.frame === other.frames[0].id,
    ))
      a.provenance.sourceFile = "different.png";
    await expect(
      f.store.accept(
        upload(
          completedReviewZip(other, {
            ...f.state,
            request: {
              ...f.request,
              annotationsSha256: await annotationDigest(other),
            },
          }),
        ),
      ),
    ).rejects.toThrow();
    const swapped = structuredClone(f.bundle);
    swapped.frames.reverse();
    await expect(
      f.store.accept(upload(completedReviewZip(swapped, f.state))),
    ).rejects.toThrow();
    expect(await readdir(f.root)).not.toContain("datasets");
  } finally {
    await f.cleanup();
  }
});

test("write failure publishes no partial dataset, retries safely and does not rewrite the original completion receipt", async () => {
  const f = await fixture();
  try {
    const write = (f.store as any).write.bind(f.store),
      spy = vi
        .spyOn(f.store as any, "write")
        .mockImplementation(
          async (root: unknown, name: unknown, bytes: unknown) => {
            if (name === "receipt.json") throw Error("simulated disk failure");
            return write(root, name, bytes);
          },
        );
    await expect(f.store.accept(upload(f.zip))).rejects.toThrow(
      "simulated disk failure",
    );
    spy.mockRestore();
    expect(await readdir(f.store.root)).toEqual([]);
    const receiptFile = (await readdir(f.completions.root))[0],
      before = await readFile(join(f.completions.root, receiptFile));
    await f.store.accept(upload(f.zip));
    expect(await readFile(join(f.completions.root, receiptFile))).toEqual(
      before,
    );
  } finally {
    await f.cleanup();
  }
});

test("refuses symlink storage and bounded inventory without accepting a dataset", async () => {
  const f = await fixture();
  try {
    await mkdir(join(f.root, "outside"));
    await symlink(join(f.root, "outside"), f.store.root);
    await expect(f.store.accept(upload(f.zip))).rejects.toThrow(
      "Private dataset directory",
    );
    expect(await readdir(join(f.root, "outside"))).toEqual([]);
    await rm(f.store.root);
    await mkdir(f.store.root);
    for (let i = 0; i < 64; i++)
      await mkdir(join(f.store.root, `partial-${i}`));
    await expect(f.store.accept(upload(f.zip))).rejects.toMatchObject({
      code: "REVIEW_DATASET_FULL",
    });
  } finally {
    await f.cleanup();
  }
});

test("bounds uploads before body allocation and restores slots after failed requests", async () => {
  const f = await fixture();
  try {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const req = (stream: Readable, headers = {}) =>
      Object.assign(stream, { headers }) as unknown as IncomingMessage;
    async function* delayed() {
      await gate;
      yield Buffer.from("{}");
    }
    const waiting = [
      f.store.receive(req(Readable.from(delayed()))),
      f.store.receive(req(Readable.from(delayed()))),
    ];
    await expect(
      f.store.receive(req(Readable.from([Buffer.from("{}")]))),
    ).rejects.toMatchObject({ code: "REVIEW_DATASET_BUSY" });
    release();
    expect(
      (await Promise.allSettled(waiting)).every((r) => r.status === "rejected"),
    ).toBe(true);
    await expect(
      f.store.receive(
        req(Readable.from([]), {
          "content-length": String(DATASET_BODY_LIMIT + 1),
        }),
      ),
    ).rejects.toMatchObject({ code: "BODY_TOO_LARGE" });
    const receipt = await f.store.receive(
      req(Readable.from([Buffer.from(JSON.stringify(upload(f.zip)))])),
    );
    expect(receipt.zipSha256).toBe(digest(f.zip));
  } finally {
    await f.cleanup();
  }
});

test("an accepted archive cannot be replaced by a symlink or silently repaired after corruption", async () => {
  const f = await fixture();
  try {
    await f.store.accept(upload(f.zip));
    const dir = (await readdir(f.store.root))[0],
      file = join(f.store.root, dir, "completed-review.zip");
    const outside = join(f.root, "outside.zip");
    await import("node:fs/promises").then((fs) => fs.writeFile(outside, f.zip));
    await rm(file);
    await symlink(outside, file);
    await expect(f.store.accept(upload(f.zip))).rejects.toThrow();
    expect(await readFile(outside)).toEqual(Buffer.from(f.zip));
  } finally {
    await f.cleanup();
  }
});
