import { test, expect, vi } from "vitest";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  mkdir,
  symlink,
  writeFile,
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
import { auditReviewEvidence } from "./review-evidence-audit";
import {
  regionClassificationChoices,
  regionDetailGroup,
} from "../shared/region-answer";
const digest = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const upload = (zip: Uint8Array) => ({
  schema: 1,
  zipSha256: digest(zip),
  zipBase64: Buffer.from(zip).toString("base64"),
});
test("regional ZIP roundtrip preserves prompts and skips, rejects changed immutable geometry", async () => {
  const f = await fixture(false, true);
  try {
    const receipt = await f.store.accept(upload(f.zip));
    const name = `${receipt.packetId}.${receipt.reviewerId}`;
    const result = await f.store.inspect(name);
    expect(result.bundle.frames[0].regionReview).toEqual(
      f.original.frames[0].regionReview,
    );
    expect(result.bundle.annotations[0].labels.regionAnswers).toEqual([
      { regionId: "candidate-1", classification: "skipped" },
    ]);
    expect(result.bundle.annotations).toEqual(f.bundle.annotations);
    const changed = structuredClone(f.bundle);
    changed.frames[0].regionReview!.regions[0].x += 0.01;
    await expect(
      f.store.accept(upload(completedReviewZip(changed, f.state))),
    ).rejects.toThrow();
    expect((await f.store.inspect(name)).bundle.frames[0].regionReview).toEqual(
      f.original.frames[0].regionReview,
    );
  } finally {
    await f.cleanup();
  }
});
test("all completed regional details including both-team minion types survive HTTP admission and exact ZIP reinspection with generic revisions unchanged", async () => {
  const f = await fixture(true, true);
  try {
    const frame = f.bundle.frames[0];
    let bundle = f.bundle;
    for (const [classification] of regionClassificationChoices)
      for (const [detail] of regionDetailGroup(classification)?.choices ?? [])
        bundle = annotate(
          bundle,
          frame.id,
          {
            ...f.bundle.annotations[0].labels,
            regionAnswers: [
              { regionId: "candidate-1", classification, detail },
            ],
          },
          "2026-10-06T04:00:00.000Z",
        );
    const state: BatchState = {
      ...f.state,
      lockedAt: "2026-10-06T04:01:00.000Z",
      request: {
        ...f.request,
        completedAt: "2026-10-06T04:01:00.000Z",
        annotationCount: bundle.annotations.length,
        annotationsSha256: await annotationDigest(bundle),
      },
    };
    const zip = completedReviewZip(bundle, state);
    const receipt = await f.store.receive(
      Object.assign(Readable.from([Buffer.from(JSON.stringify(upload(zip)))]), {
        headers: {},
      }) as unknown as IncomingMessage,
    );
    const name = `${receipt.packetId}.${receipt.reviewerId}`;
    const restored = await new CompletedDatasets(
      f.store.root,
      f.inbox,
      f.completions,
    ).inspect(name);
    expect(restored.bundle.annotations).toEqual(bundle.annotations);
    expect(
      restored.bundle.annotations.slice(0, f.bundle.annotations.length),
    ).toEqual(f.bundle.annotations);
    expect(restored.bundle.frames[0].regionReview).toEqual(
      f.original.frames[0].regionReview,
    );
    expect(restored.bundle.frames[0].image).toBe(f.original.frames[0].image);
    expect(restored.bundle.frames[0].provenance).toEqual(
      f.original.frames[0].provenance,
    );
    expect(restored.bundle.annotations.at(-1)!.labels.regionAnswers).toEqual([
      {
        regionId: "candidate-1",
        classification: "obscured_multiple_unsure",
        detail: "too_small_blurry",
      },
    ]);
    expect(await annotationDigest(restored.bundle)).toBe(
      state.request!.annotationsSha256,
    );
    expect(
      await readFile(join(f.store.root, name, "completed-review.zip")),
    ).toEqual(Buffer.from(zip));
    expect(Buffer.from(completedReviewZip(restored.bundle, state))).toEqual(
      Buffer.from(zip),
    );
    const audit = await auditReviewEvidence(f.root);
    expect(audit.invalidDatasets).toEqual([]);
    expect(audit.acceptedDatasets).toHaveLength(1);
    expect(
      restored.bundle.annotations.slice(f.bundle.annotations.length),
    ).toHaveLength(17);
  } finally {
    await f.cleanup();
  }
});
test("HTTP admission rejects unknown/cross-class details and changed details with a stale annotation digest", async () => {
  const f = await fixture(true, true);
  try {
    const bundle = annotate(
      f.bundle,
      f.bundle.frames[0].id,
      {
        ...f.bundle.annotations[0].labels,
        regionAnswers: [
          {
            regionId: "candidate-1",
            classification: "not_minion",
            detail: "garen",
          },
        ],
      },
      "2026-10-06T04:00:00.000Z",
    );
    const state: BatchState = {
      ...f.state,
      request: {
        ...f.request,
        annotationCount: bundle.annotations.length,
        annotationsSha256: await annotationDigest(bundle),
      },
    };
    const receive = (zip: Uint8Array) =>
      f.store.receive(
        Object.assign(
          Readable.from([Buffer.from(JSON.stringify(upload(zip)))]),
          { headers: {} },
        ) as unknown as IncomingMessage,
      );
    for (const detail of ["target_covered", "unknown_detail"]) {
      const invalid = structuredClone(bundle);
      (
        invalid.annotations.at(-1)!.labels.regionAnswers![0] as {
          detail: string;
        }
      ).detail = detail;
      // Bypass authoring-side validation to construct a CRC-valid hostile upload.
      // Restore the parser before HTTP admission: the receiver must revalidate it.
      const parse = vi
        .spyOn(verificationBundleSchema, "parse")
        .mockReturnValue(invalid);
      let zip: Uint8Array;
      try {
        zip = completedReviewZip(invalid, state);
      } finally {
        parse.mockRestore();
      }
      await expect(receive(zip!)).rejects.toMatchObject({
        code: "REVIEW_DATASET_INVALID",
        status: 400,
      });
    }
    const changed = structuredClone(bundle);
    changed.annotations.at(-1)!.labels.regionAnswers![0].detail = "vex";
    await expect(
      receive(completedReviewZip(changed, state)),
    ).rejects.toMatchObject({
      code: "REVIEW_DATASET_INVALID",
      status: 400,
    });
    await expect(readdir(f.store.root)).rejects.toMatchObject({
      code: "ENOENT",
    });
    const receipt = await receive(completedReviewZip(bundle, state));
    expect(receipt.annotationsSha256).toBe(state.request!.annotationsSha256);
  } finally {
    await f.cleanup();
  }
});
async function fixture(nested = false, regional = false) {
  const root = await mkdtemp(join(tmpdir(), "101-dataset-")),
    base = nested ? join(root, "bot", "verification") : root,
    inbox = new ReviewInbox(join(base, "inbox"));
  const original = verificationBundleSchema.parse(
    JSON.parse(await readFile("tests/fixtures/verification.json", "utf8")),
  );
  if (regional)
    original.frames[0].regionReview = {
      schema: 1,
      coverage: "partial_candidates",
      coordinateSpace: "normalized_original_image",
      imageSha256: original.frames[0].provenance.imageSha256,
      regions: [
        {
          id: "candidate-1",
          x: 0.2,
          y: 0.3,
          width: 0.1,
          height: 0.1,
          selectionReason: "unresolved_candidate",
        },
      ],
    };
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
    if (frame.regionReview)
      labels.regionAnswers = [
        { regionId: "candidate-1", classification: "skipped" },
      ];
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
  const completions = new ReviewCompletionLog(join(base, "completions"), inbox),
    store = new CompletedDatasets(
      join(base, nested ? "completed-datasets" : "datasets"),
      inbox,
      completions,
    );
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
    await symlink(join(f.root, "outside"), f.store.root, process.platform === "win32" ? "junction" : "dir");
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

test("read-only inspection never promotes a receipt to labels and distinguishes reused completion IDs by exact reviewer/batch", async () => {
  const f = await fixture(true);
  try {
    await f.completions.record(f.request);
    const countsOnly = await auditReviewEvidence(f.root);
    expect(countsOnly.acceptedDatasets).toHaveLength(0);
    expect(countsOnly.receiptOnly).toHaveLength(1);
    expect(countsOnly.receiptOnly[0].humanAnswersAvailable).toBe(false);
    await f.store.accept(upload(f.zip));
    await f.completions.record({ ...f.request, reviewerId: randomUUID() });
    const before = new Map<string, string>();
    async function snapshot(root: string, out: Map<string, string>) {
      for (const entry of await readdir(root, { withFileTypes: true })) {
        const file = join(root, entry.name);
        if (entry.isDirectory()) await snapshot(file, out);
        else out.set(file, digest(await readFile(file)));
      }
    }
    await snapshot(f.root, before);
    const report = await auditReviewEvidence(f.root);
    expect(report.acceptedDatasets).toHaveLength(1);
    expect(report.receiptOnly).toHaveLength(1);
    expect(report.invalidDatasets).toHaveLength(0);
    expect(report.invalidReceipts).toHaveLength(0);
    expect(report.acceptedDatasets[0].annotationCount).toBe(
      f.bundle.annotations.length,
    );
    expect(
      report.acceptedDatasets[0].labelScope.partialOrUnspecifiedPointSets,
    ).toBe(report.acceptedDatasets[0].labelScope.latestPointSets);
    expect(
      report.acceptedDatasets[0].labelScope
        .explicitReviewedTemporalHistoryValues,
    ).toBeGreaterThan(0);
    const after = new Map<string, string>();
    await snapshot(f.root, after);
    expect(after).toEqual(before);
    expect(report.trainingStarted).toBe(false);
    expect(report.filesChanged).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("audit refuses changed archives, missing completion proof and traversal instead of claiming available labels", async () => {
  const f = await fixture(true);
  try {
    await f.store.accept(upload(f.zip));
    const name = (await readdir(f.store.root))[0];
    await expect(f.store.inspect("../../outside")).rejects.toThrow();
    const log = (await readdir(f.completions.root))[0];
    await rm(join(f.completions.root, log));
    const missing = await auditReviewEvidence(f.root);
    expect(missing.acceptedDatasets).toHaveLength(0);
    expect(missing.invalidDatasets).toEqual([name]);
    await f.completions.record(f.request);
    const file = join(f.store.root, name, "completed-review.zip"),
      fs = await import("node:fs/promises");
    await fs.writeFile(file, Buffer.from("corrupted archive"));
    const invalid = await auditReviewEvidence(f.root);
    expect(invalid.acceptedDatasets).toHaveLength(0);
    expect(invalid.receiptOnly).toHaveLength(1);
    expect(invalid.invalidDatasets).toEqual([name]);
    expect(await readFile(file, "utf8")).toBe("corrupted archive");
  } finally {
    await f.cleanup();
  }
});

test("inspection refuses a changed original packet even when stills and provenance match", async () => {
  const f = await fixture(true);
  try {
    await f.store.accept(upload(f.zip));
    const name = (await readdir(f.store.root))[0];
    const packetFile = join(f.inbox.root, f.request.packetId + ".json"),
      metaFile = join(f.inbox.root, f.request.packetId + ".meta.json"),
      original = JSON.parse(await readFile(packetFile, "utf8")),
      meta = JSON.parse(await readFile(metaFile, "utf8"));
    // A source metadata change retains the exact frame/image/clip fields but
    // breaks the completion's immutable source checksum.
    original.batch = {
      id: original.id,
      title: "changed source title",
      createdAt: "2026-10-05T00:00:00.000Z",
    };
    const changed = Buffer.from(JSON.stringify(original));
    await writeFile(packetFile, changed);
    await writeFile(
      metaFile,
      JSON.stringify({
        ...meta,
        bytes: changed.length,
        sha256: digest(changed),
      }),
    );
    expect((await f.inbox.packet(f.request.packetId)).frames).toEqual(
      f.original.frames,
    );
    await expect(f.store.inspect(name)).rejects.toThrow();
    const report = await auditReviewEvidence(f.root);
    expect(report.acceptedDatasets).toHaveLength(0);
    expect(report.invalidDatasets).toEqual([name]);
    expect(report.invalidReceipts).toHaveLength(1);
  } finally {
    await f.cleanup();
  }
});
