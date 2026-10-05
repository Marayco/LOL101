/** Private, bounded, read-only media delivery over the existing pinned host connection. */
import { open, readdir, mkdir, link, unlink, lstat } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { ProtocolError } from "../shared/protocol";
import {
  reviewPacketSummarySchema,
  REVIEW_PACKET_LIMIT,
} from "../shared/review-inbox";
import {
  verificationBundleSchema,
  verifyMedia,
  type VerificationBundle,
} from "../shared/verification";
const digest = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");
export class ReviewInbox {
  constructor(readonly root: string) {}
  private async read(name: string, limit: number) {
    const root = await lstat(this.root);
    if (!root.isDirectory() || root.isSymbolicLink())
      throw Error("Private review directory required");
    const f = await open(
      join(this.root, name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const s = await f.stat();
      if (!s.isFile() || s.size > limit) throw Error("Invalid review file");
      return await f.readFile();
    } finally {
      await f.close();
    }
  }
  async list() {
    let entries;
    try {
      entries = await readdir(this.root, { withFileTypes: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
    if (entries.length > 256)
      throw Error("Review inbox inventory limit exceeded");
    const out = [];
    for (const e of entries) {
      if (!e.isFile() || !/^[a-f0-9]{64}\.meta\.json$/.test(e.name)) continue;
      try {
        const value = reviewPacketSummarySchema.parse(
          JSON.parse((await this.read(e.name, 4000)).toString()),
        );
        if (e.name !== `${value.packetId}.meta.json`) continue;
        out.push(value);
      } catch {
        /* Incomplete media stays unavailable; no fabricated frame. */
      }
      if (out.length > 64) throw Error("Review inbox packet limit exceeded");
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  private async readPacket(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id))
      throw new ProtocolError("NOT_FOUND", "Review unavailable", 404);
    try {
      const meta = reviewPacketSummarySchema.parse(
        JSON.parse((await this.read(`${id}.meta.json`, 4000)).toString()),
      );
      const bytes = await this.read(`${id}.json`, REVIEW_PACKET_LIMIT);
      if (
        meta.packetId !== id ||
        meta.bytes !== bytes.length ||
        meta.sha256 !== digest(bytes)
      )
        throw Error("Review changed");
      const value = verificationBundleSchema.parse(
        JSON.parse(bytes.toString()),
      );
      if (
        value.id !== meta.reviewId ||
        value.frames.length !== meta.frameCount ||
        value.annotations.length
      )
        throw Error("Invalid curated review");
      await verifyMedia(value);
      return { value, text: bytes.toString() };
    } catch {
      throw new ProtocolError(
        "REVIEW_UNAVAILABLE",
        "Review media is incomplete or unavailable. Retry after the Mac reconnects.",
        404,
      );
    }
  }
  async packet(id: string) {
    return (await this.readPacket(id)).value;
  }
  async packetText(id: string) {
    return (await this.readPacket(id)).text;
  }
  /** Strong cache binding; bounded bytes only, without repeated image decoding. */
  async fingerprint(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw Error("Invalid packet identity");
    const meta = await this.read(`${id}.meta.json`, 4000),
      bytes = await this.read(`${id}.json`, REVIEW_PACKET_LIMIT);
    return digest(meta) + ":" + digest(bytes);
  }
  async enqueue(value: VerificationBundle) {
    const bundle = await verifyMedia(verificationBundleSchema.parse(value));
    if (bundle.annotations.length)
      throw Error("Curate original examples without revealing human answers");
    const bytes = Buffer.from(JSON.stringify(bundle)),
      packetId = digest(bundle.id);
    if (bytes.length > REVIEW_PACKET_LIMIT)
      throw Error("Review packet exceeds 25 MB");
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const privateRoot = await lstat(this.root);
    if (!privateRoot.isDirectory() || privateRoot.isSymbolicLink())
      throw Error("Private review directory required");
    const existing = (await this.list()).find((r) => r.packetId === packetId);
    if (existing) {
      if (existing.sha256 !== digest(bytes))
        throw Error(
          "Existing review ID has different content; use a new batch ID",
        );
      try {
        await this.packet(existing.packetId);
        return existing;
      } catch {
        /* Repair missing media only if the original immutable bytes still match. */
      }
    }
    if (!existing && (await this.list()).length >= 64)
      throw Error(
        "Private inbox is full; retain source evidence and curate a later batch",
      );
    const meta = reviewPacketSummarySchema.parse({
      packetId,
      reviewId: bundle.id,
      title: bundle.batch?.title ?? bundle.id,
      createdAt:
        existing?.createdAt ??
        bundle.batch?.createdAt ??
        new Date().toISOString(),
      frameCount: bundle.frames.length,
      bytes: bytes.length,
      sha256: digest(bytes),
    });
    for (const [suffix, data] of [
      [".json", bytes],
      [".meta.json", Buffer.from(JSON.stringify(meta))],
    ] as const) {
      const temp = join(this.root, `.${randomUUID()}.tmp`),
        handle = await open(temp, "wx", 0o600);
      try {
        await handle.writeFile(data);
      } finally {
        await handle.close();
      }
      try {
        try {
          await link(temp, join(this.root, packetId + suffix));
        } catch (e) {
          if (
            (e as NodeJS.ErrnoException).code !== "EEXIST" ||
            digest(await this.read(packetId + suffix, REVIEW_PACKET_LIMIT)) !==
              digest(data)
          )
            throw e;
        }
      } finally {
        await unlink(temp);
      }
    }
    return meta;
  }
}
