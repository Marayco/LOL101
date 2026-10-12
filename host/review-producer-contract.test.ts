import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  recordedPrediction,
  verificationBundleSchema,
  verifyMedia,
} from "../shared/verification";

it.each(["legacy", "capture_observation", "regional_candidates"])(
  "accepts %s Python evidence through the current review contract without inventing labels",
  async (kind) => {
    const root = mkdtempSync(join(tmpdir(), "101-producer-contract-"));
    try {
      const code = `
import sys,json
from pathlib import Path
import numpy as np
sys.path.insert(0,'host/bot')
from review_observations import retain
from review_packets import queue_run_review
root=Path(sys.argv[1]);source=root/'runs/20261005T160230.120271Z';source.mkdir(parents=True)
(source/'source-provenance.json').write_text(json.dumps({'commit':'a'*40}))
(source/'summary.json').write_text('{}');(source/'shadow-config.json').write_text('{"enabled":false}')
retain(source,'verify-observation-00',np.zeros((748,1280,3),np.uint8),
       ({'ready':True,'hero':{'x':.46,'y':.35},'minions':[{'x':.55,'y':.35,'width':.03},{'x':.75,'y':.4,'width':.04}]} if sys.argv[2]=='regional_candidates' else
        {'ready':False,'reason':'synthetic contract fixture','minionCounts':{'ally':2,'enemy':0}}),
       {'frameId':23,'at':125.5,'source':'native_estimate'},42)
if sys.argv[2]=='legacy':
 p=source/'verify-observation-00.json';info=json.loads(p.read_text());del info['reviewObservation'];p.write_text(json.dumps(info))
result=queue_run_review(source,base=root/'runs',destination=root/'inbox')
print(json.dumps(result))
`;
      const result = JSON.parse(
        execFileSync(process.env.ONE01_BOT_PYTHON ?? (process.platform === "win32" ? "python" : "python3"), ["-c", code, root, kind], {
          encoding: "utf8",
          timeout: 5000,
        }),
      );
      expect(result).toMatchObject({ status: "queued", frames: 1 });
      const packet = verificationBundleSchema.parse(
        JSON.parse(
          readFileSync(
            join(
              root,
              "inbox",
              `${createHash("sha256").update(result.reviewId).digest("hex")}.json`,
            ),
            "utf8",
          ),
        ),
      );
      await verifyMedia(packet);
      expect(packet.annotations).toEqual([]);
      if (kind === "regional_candidates") {
        expect(packet.frames[0].regionReview?.regions).toHaveLength(2);
        expect(packet.frames[0].regionReview?.imageSha256).toBe(packet.frames[0].provenance.imageSha256);
        expect(packet.frames[0].predictions).toBeUndefined();
      } else expect(recordedPrediction(packet.frames[0])?.minions).toEqual(
        kind === "legacy"
          ? { ally: 2, enemy: 0 }
          : { ally: null, enemy: null, unassigned: null },
      );
      expect(packet.frames[0].provenance.frameId).toBe(23);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
