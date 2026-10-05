/** Append-only completion receipts. Labels/media stay on the Player; no training. */
import { constants } from "node:fs";
import { mkdir, lstat, open, link, unlink, readdir } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  completionRequestSchema,
  completionReceiptSchema,
} from "../shared/verification-batch";
import { ProtocolError } from "../shared/protocol";
import { ReviewInbox } from "./review-inbox";
export class ReviewCompletionLog {
  constructor(
    readonly root: string,
    readonly inbox: ReviewInbox,
  ) {}
  async record(value: unknown) {
    const request = completionRequestSchema.parse(value);
    const packet = (await this.inbox.list()).find(
      (p) => p.packetId === request.packetId,
    );
    if (
      !packet ||
      packet.reviewId !== request.reviewId ||
      packet.sha256 !== request.packetSha256 ||
      packet.frameCount !== request.frameCount ||
      request.annotationCount < request.frameCount
    )
      throw new ProtocolError(
        "REVIEW_SOURCE_MISMATCH",
        "Completion does not match an available batch.",
        409,
      );
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const stat = await lstat(this.root);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw Error("Private completion directory required");
    const name = join(
      this.root,
      `${request.packetId}.${request.reviewerId}.json`,
    );
    const read = async () => {
      const f = await open(
        name,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await f.stat();
        if (!stat.isFile() || stat.size > 20000)
          throw Error("Invalid completion log");
        const record = JSON.parse((await f.readFile()).toString());
        const original = completionRequestSchema.parse(record.request);
        const receipt = completionReceiptSchema.parse(record.receipt);
        if (JSON.stringify(original) !== JSON.stringify(request))
          throw new ProtocolError(
            "REVIEW_ALREADY_COMPLETED",
            "This reviewer already completed this batch with a different log.",
            409,
          );
        if (
          receipt.completionId !== request.completionId ||
          receipt.reviewId !== request.reviewId ||
          receipt.annotationsSha256 !== request.annotationsSha256
        )
          throw Error("Invalid completion receipt");
        return receipt;
      } finally {
        await f.close();
      }
    };
    try {
      return await read();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if ((await readdir(this.root)).length >= 1024)
      throw new ProtocolError(
        "REVIEW_LOG_FULL",
        "Completion log is full. Your local completed batch remains locked.",
        503,
      );
    const receipt = completionReceiptSchema.parse({
      schema: 1,
      completionId: request.completionId,
      reviewId: request.reviewId,
      annotationsSha256: request.annotationsSha256,
      loggedAt: new Date().toISOString(),
    });
    const temp = join(this.root, `.${randomUUID()}.tmp`),
      file = await open(temp, "wx", 0o600);
    try {
      await file.writeFile(JSON.stringify({ request, receipt }));
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      try {
        await link(temp, name);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
      return await read();
    } finally {
      await unlink(temp);
    }
  }
}
