/** Validated original ZIPs only. Never extract paths, overwrite labels or start training. */
import { constants } from "node:fs";
import type { IncomingMessage } from "node:http";
import { body } from "./http";
import { mkdir, lstat, open, rename, rm, readdir } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  datasetUploadSchema,
  datasetReceiptSchema,
  DATASET_BODY_LIMIT,
} from "../shared/completed-dataset";
import {
  COMPLETED_ZIP_LIMIT,
  completedReviewZip,
} from "../shared/verification-zip";
import {
  batchStateSchema,
  annotationDigest,
  completionRequestSchema,
  completionReceiptSchema,
  matchesReceipt,
} from "../shared/verification-batch";
import { verificationBundleSchema, verifyMedia } from "../shared/verification";
import { ProtocolError } from "../shared/protocol";
import { ReviewInbox } from "./review-inbox";
import { ReviewCompletionLog } from "./review-completions";
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const invalid = () =>
  new ProtocolError(
    "REVIEW_DATASET_INVALID",
    "Completed ZIP does not match its locked review and original evidence.",
    400,
  );
const manifestSchema = z
  .object({
    schema: z.literal(1),
    purpose: z.literal("completed_perception_review"),
    reviewId: verificationBundleSchema.shape.id,
    sourceCommit: verificationBundleSchema.shape.sourceCommit,
    completion: batchStateSchema,
    frames: z
      .array(
        z
          .object({
            id: verificationBundleSchema.shape.frames.element.shape.id,
            provenance:
              verificationBundleSchema.shape.frames.element.shape.provenance,
            file: z.string().regex(/^stills\/frame-\d{3}\.(jpg|png)$/),
            regionReview:
              verificationBundleSchema.shape.frames.element.shape.regionReview,
          })
          .strict(),
      )
      .min(1)
      .max(100),
    annotations: verificationBundleSchema.shape.annotations,
    mediaScope: z.literal("original_stills_only"),
    localizationSemantics: z.literal(
      "Point anchors are separate labels, never bounding boxes. Counts remain independent.",
    ),
  })
  .strict();

/** Parse only bounded STORED local records. Canonical rebuild below verifies CRC,
 * central records, offsets, sizes, flags and exact end-of-archive bytes as well. */
function storedFiles(bytes: Buffer) {
  const files = new Map<string, Buffer>();
  let at = 0;
  while (at + 30 <= bytes.length && bytes.readUInt32LE(at) === 0x04034b50) {
    if (
      files.size >= 101 ||
      bytes.readUInt16LE(at + 6) !== 0x800 ||
      bytes.readUInt16LE(at + 8) !== 0
    )
      throw invalid();
    const size = bytes.readUInt32LE(at + 18),
      expanded = bytes.readUInt32LE(at + 22),
      names = bytes.readUInt16LE(at + 26),
      extra = bytes.readUInt16LE(at + 28),
      start = at + 30 + names + extra;
    if (
      size !== expanded ||
      extra !== 0 ||
      names < 1 ||
      names > 64 ||
      start + size > bytes.length
    )
      throw invalid();
    const name = new TextDecoder("utf-8", { fatal: true }).decode(
      bytes.subarray(at + 30, at + 30 + names),
    );
    if (
      !/^(completed-review\.json|stills\/frame-\d{3}\.(jpg|png))$/.test(name) ||
      files.has(name)
    )
      throw invalid();
    files.set(name, bytes.subarray(start, start + size));
    at = start + size;
  }
  if (!files.has("completed-review.json")) throw invalid();
  return files;
}

export class CompletedDatasets {
  private serial: Promise<unknown> = Promise.resolve();
  private uploads = 0;
  constructor(
    readonly root: string,
    readonly inbox: ReviewInbox,
    readonly completions: ReviewCompletionLog,
  ) {}
  async receive(req: IncomingMessage) {
    if (this.uploads >= 2)
      throw new ProtocolError(
        "REVIEW_DATASET_BUSY",
        "Mac is receiving another completed review. Retry safely later.",
        503,
      );
    this.uploads++;
    try {
      return await this.accept(await body(req, DATASET_BODY_LIMIT));
    } finally {
      this.uploads--;
    }
  }
  accept(value: unknown) {
    const work = this.serial.then(() => this.acceptOne(value));
    this.serial = work.catch(() => {});
    return work;
  }
  private async read(root: string, name: string, limit: number) {
    const dir = await lstat(root);
    if (!dir.isDirectory() || dir.isSymbolicLink())
      throw Error("Private dataset directory required");
    const file = await open(
      join(root, name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const s = await file.stat();
      if (!s.isFile() || s.size > limit) throw Error("Invalid dataset file");
      return await file.readFile();
    } finally {
      await file.close();
    }
  }
  private async write(root: string, name: string, bytes: Uint8Array) {
    const file = await open(join(root, name), "wx", 0o600);
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
  }
  private async validate(value: unknown) {
    const upload = datasetUploadSchema.parse(value),
      bytes = Buffer.from(upload.zipBase64, "base64");
    if (
      bytes.length > COMPLETED_ZIP_LIMIT ||
      bytes.toString("base64") !== upload.zipBase64 ||
      sha(bytes) !== upload.zipSha256
    )
      throw invalid();
    let manifest, bundle, original;
    try {
      const files = storedFiles(bytes);
      manifest = manifestSchema.parse(
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            files.get("completed-review.json")!,
          ),
        ),
      );
      if (
        manifest.completion.phase !== "completed" ||
        manifest.completion.origin !== "reviewer" ||
        !manifest.completion.request ||
        manifest.completion.receipt ||
        files.size !== manifest.frames.length + 1
      )
        throw invalid();
      const request = manifest.completion.request;
      if (
        request.packetId !== manifest.completion.packet?.packetId ||
        request.packetSha256 !== manifest.completion.packet.sha256
      )
        throw invalid();
      const packet = (await this.inbox.list()).find(
        (p) => p.packetId === request.packetId,
      );
      if (
        !packet ||
        packet.sha256 !== request.packetSha256 ||
        packet.reviewId !== request.reviewId ||
        packet.frameCount !== request.frameCount
      )
        throw invalid();
      original = await this.inbox.packet(request.packetId);
      bundle = verificationBundleSchema.parse({
        schema: 1,
        purpose: "perception_verification_only",
        id: manifest.reviewId,
        sourceCommit: manifest.sourceCommit,
        frames: manifest.frames.map((f, i) => {
          const image = files.get(f.file);
          if (!image) throw invalid();
          // Historical clip-scoped answers validate against the already-held
          // exact original clip; ZIP delivery still sends original stills only.
          return {
            id: f.id,
            provenance: f.provenance,
            image: `data:image/${f.file.endsWith("png") ? "png" : "jpeg"};base64,${image.toString("base64")}`,
            clip: original!.frames[i]?.clip,
            regionReview: f.regionReview,
          };
        }),
        annotations: manifest.annotations,
      });
      // No archive extension, compression, hidden entries, paths or mutated answers.
      if (
        !Buffer.from(completedReviewZip(bundle, manifest.completion)).equals(
          bytes,
        )
      )
        throw invalid();
      await verifyMedia(bundle);
      if (
        (await annotationDigest(bundle)) !==
        manifest.completion.request.annotationsSha256
      )
        throw invalid();
    } catch {
      throw invalid();
    }
    const request = manifest.completion.request!;
    if (
      request.packetId !== manifest.completion.packet?.packetId ||
      request.packetSha256 !== manifest.completion.packet.sha256
    )
      throw invalid();
    if (
      original.id !== bundle.id ||
      original.sourceCommit !== bundle.sourceCommit ||
      original.frames.length !== bundle.frames.length ||
      original.frames.some(
        (f, i) =>
          f.id !== bundle.frames[i].id ||
          f.image !== bundle.frames[i].image ||
          JSON.stringify(f.regionReview) !==
            JSON.stringify(bundle.frames[i].regionReview) ||
          JSON.stringify(f.provenance) !==
            JSON.stringify(bundle.frames[i].provenance),
      )
    )
      throw invalid();
    return { upload, bytes, request, bundle };
  }
  /** Local read-only inspection repeats the same archive/source proof. A receipt
   * without its valid immutable ZIP is never returned as human evidence. */
  async proofFingerprint(name: string) {
    if (!/^[a-f0-9]{64}\.[a-fA-F0-9-]{36}$/.test(name)) throw invalid();
    const root = await lstat(this.root);
    if (!root.isDirectory() || root.isSymbolicLink()) throw invalid();
    const dir = join(this.root, name);
    const receipt = await this.read(dir, "receipt.json", 4000),
      bytes = await this.read(dir, "completed-review.zip", COMPLETED_ZIP_LIMIT);
    const log = await this.read(this.completions.root, name + ".json", 20000);
    if (
      JSON.stringify((await readdir(dir)).sort()) !==
      JSON.stringify(["completed-review.zip", "receipt.json"])
    )
      throw invalid();
    return (
      sha(receipt) +
      ":" +
      sha(bytes) +
      ":" +
      sha(log) +
      ":" +
      (await this.inbox.fingerprint(name.slice(0, 64)))
    );
  }
  async inspect(name: string) {
    if (!/^[a-f0-9]{64}\.[a-fA-F0-9-]{36}$/.test(name)) throw invalid();
    const root = await lstat(this.root);
    if (!root.isDirectory() || root.isSymbolicLink()) throw invalid();
    const dir = join(this.root, name);
    const receipt = datasetReceiptSchema.parse(
      JSON.parse((await this.read(dir, "receipt.json", 4000)).toString()),
    );
    const bytes = await this.read(
      dir,
      "completed-review.zip",
      COMPLETED_ZIP_LIMIT,
    );
    if (
      name !== `${receipt.packetId}.${receipt.reviewerId}` ||
      bytes.length !== receipt.bytes ||
      sha(bytes) !== receipt.zipSha256 ||
      JSON.stringify((await readdir(dir)).sort()) !==
        JSON.stringify(["completed-review.zip", "receipt.json"])
    )
      throw invalid();
    const proof = await this.validate({
      schema: 1,
      zipSha256: receipt.zipSha256,
      zipBase64: bytes.toString("base64"),
    });
    const request = proof.request;
    if (
      receipt.completionId !== request.completionId ||
      receipt.reviewId !== request.reviewId ||
      receipt.packetId !== request.packetId ||
      receipt.reviewerId !== request.reviewerId ||
      receipt.annotationsSha256 !== request.annotationsSha256 ||
      receipt.frameCount !== request.frameCount ||
      receipt.annotationCount !== request.annotationCount
    )
      throw invalid();
    const log = JSON.parse(
      (
        await this.read(this.completions.root, name + ".json", 20000)
      ).toString(),
    );
    const original = completionRequestSchema.parse(log.request),
      logged = completionReceiptSchema.parse(log.receipt);
    if (
      JSON.stringify(original) !== JSON.stringify(request) ||
      !matchesReceipt(original, logged)
    )
      throw invalid();
    return { receipt, bundle: proof.bundle };
  }
  private async acceptOne(value: unknown) {
    const { upload, bytes, request } = await this.validate(value);
    // Also checks exact original packet checksum and append-only reviewer completion.
    await this.completions.record(request);
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const privateRoot = await lstat(this.root);
    if (!privateRoot.isDirectory() || privateRoot.isSymbolicLink())
      throw Error("Private dataset directory required");
    const dest = join(this.root, `${request.packetId}.${request.reviewerId}`);
    const existing = async () => {
      const receipt = datasetReceiptSchema.parse(
        JSON.parse((await this.read(dest, "receipt.json", 4000)).toString()),
      );
      const data = await this.read(
        dest,
        "completed-review.zip",
        COMPLETED_ZIP_LIMIT,
      );
      if (
        receipt.completionId !== request.completionId ||
        receipt.annotationsSha256 !== request.annotationsSha256 ||
        receipt.reviewId !== request.reviewId ||
        receipt.packetId !== request.packetId ||
        receipt.reviewerId !== request.reviewerId ||
        receipt.frameCount !== request.frameCount ||
        receipt.annotationCount !== request.annotationCount ||
        receipt.zipSha256 !== upload.zipSha256 ||
        receipt.bytes !== bytes.length ||
        sha(data) !== receipt.zipSha256 ||
        !data.equals(bytes)
      )
        throw new ProtocolError(
          "REVIEW_DATASET_CONFLICT",
          "An accepted dataset cannot be replaced. Your Windows originals remain unchanged.",
          409,
        );
      return receipt;
    };
    try {
      return await existing();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const inventory = await readdir(this.root, { withFileTypes: true });
    if (inventory.length >= 64)
      throw new ProtocolError(
        "REVIEW_DATASET_FULL",
        "Mac dataset storage is full. Keep the local ZIP and retry later.",
        503,
      );
    // 64 bounded archives cap committed data at 512 MB; incomplete directories count too.
    const receipt = datasetReceiptSchema.parse({
      schema: 1,
      completionId: request.completionId,
      reviewId: request.reviewId,
      packetId: request.packetId,
      reviewerId: request.reviewerId,
      annotationsSha256: request.annotationsSha256,
      zipSha256: upload.zipSha256,
      bytes: bytes.length,
      frameCount: request.frameCount,
      annotationCount: request.annotationCount,
      acceptedAt: new Date().toISOString(),
    });
    const temp = join(this.root, `.${randomUUID()}.tmp`);
    await mkdir(temp, { mode: 0o700 });
    try {
      await this.write(temp, "completed-review.zip", bytes);
      await this.write(
        temp,
        "receipt.json",
        Buffer.from(JSON.stringify(receipt)),
      );
      // Each file is flushed above. Windows cannot fsync a directory handle;
      // retain the additional directory durability barrier on POSIX hosts.
      if (process.platform !== "win32") {
        const prepared = await open(temp, constants.O_RDONLY);
        try {
          await prepared.sync();
        } finally {
          await prepared.close();
        }
      }
      // Publish the complete pair together; rename cannot replace a nonempty dataset.
      try {
        await rename(temp, dest);
      } catch (e) {
        if (
          !["EEXIST", "ENOTEMPTY"].includes(
            (e as NodeJS.ErrnoException).code ?? "",
          )
        )
          throw e;
      }
      if (process.platform !== "win32") {
        const directory = await open(this.root, constants.O_RDONLY);
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      }
      return await existing();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
}
