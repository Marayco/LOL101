/** Special files must fail closed before open can wait for a local writer. */
import { test, expect } from "vitest";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
const run = promisify(execFile);
const packetId = "a".repeat(64),
  reviewerId = "00000000-0000-4000-8000-000000000001",
  name = `${packetId}.${reviewerId}`;

for (const boundary of ["dataset", "inbox", "completion", "audit"] as const)
  test.skipIf(process.platform === "win32")(
    `a FIFO ${boundary} file rejects promptly without blocking or fabricating evidence`,
    async () => {
      const root = await mkdtemp(join(tmpdir(), "101-review-special-"));
      try {
        const directory =
          boundary === "dataset"
            ? join(root, name)
            : boundary === "audit"
              ? join(root, "bot/verification/completions")
              : root;
        await mkdir(directory, { recursive: true });
        const file = join(
          directory,
          boundary === "dataset"
            ? "receipt.json"
            : boundary === "inbox"
              ? `${packetId}.meta.json`
              : `${name}.json`,
        );
        execFileSync("mkfifo", [file]);
        // A child bounds regression failure: the old blocking open must never
        // strand a test worker or interact with production private storage.
        const code = `
          import { CompletedDatasets } from './host/completed-datasets.ts';
          import { ReviewInbox } from './host/review-inbox.ts';
          import { ReviewCompletionLog } from './host/review-completions.ts';
          import { auditReviewEvidence } from './host/review-evidence-audit.ts';
          const root=process.argv[1], boundary=process.argv[2];
          try {
            if(boundary==='dataset') await new CompletedDatasets(root,null,null).inspect(${JSON.stringify(name)});
            else if(boundary==='inbox') await new ReviewInbox(root).packet(${JSON.stringify(packetId)});
            else if(boundary==='completion') {
              const request={schema:1,completionId:${JSON.stringify(reviewerId)},reviewerId:${JSON.stringify(reviewerId)},reviewId:'fixture',packetId:${JSON.stringify(packetId)},packetSha256:${JSON.stringify(packetId)},annotationsSha256:${JSON.stringify(packetId)},completedAt:'2026-10-05T00:00:00.000Z',frameCount:1,annotationCount:1};
              await new ReviewCompletionLog(root,{list:async()=>[{packetId:request.packetId,sha256:request.packetSha256,reviewId:request.reviewId,frameCount:1}]}).record(request);
            } else {
              const report=await auditReviewEvidence(root);
              if(report.invalidReceipts.length!==1 || report.acceptedDatasets.length!==0) process.exit(1);
              console.log('rejected');process.exit(0);
            }
            console.log('incorrectly accepted');
          } catch { console.log('rejected'); }
        `;
        const result = await run(
          process.execPath,
          [
            "--import",
            "tsx",
            "--input-type=module",
            "-e",
            code,
            root,
            boundary,
          ],
          { timeout: 2000, maxBuffer: 1000 },
        );
        expect(result.stdout.trim()).toBe("rejected");
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
