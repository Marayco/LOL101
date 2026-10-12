import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { completedReviewZip } from "../shared/verification-zip";
import {
  annotate,
  unknownLabels,
  verificationBundleSchema,
} from "../shared/verification";
const fixture = verificationBundleSchema.parse(
  JSON.parse(readFileSync("tests/fixtures/verification.json", "utf8")),
);
const completed = () =>
  fixture.frames.reduce((b, f) => annotate(b, f.id, unknownLabels()), fixture);
const state = {
  schema: 1 as const,
  phase: "completed" as const,
  origin: "reviewer" as const,
  lockedAt: "2026-10-05T00:00:00.000Z",
};
test("completed ZIP independently decodes all original stills and answers, without video or host paths", () => {
  const b = completed(),
    before = JSON.stringify(b);
  const zip = completedReviewZip(b, state);
  const result = JSON.parse(
    execFileSync(
      process.env.ONE01_BOT_PYTHON ?? (process.platform === "win32" ? "python" : "python3"),
      [
        "-c",
        `import io,sys,zipfile,json,hashlib
z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()));assert z.testzip() is None
m=json.loads(z.read('completed-review.json'));assert len(z.namelist())==len(m['frames'])+1
assert all(f['provenance']['imageSha256']==hashlib.sha256(z.read(f['file'])).hexdigest() for f in m['frames'])
assert all(not n.endswith('.mp4') and not n.startswith('/') and '..' not in n for n in z.namelist())
print(json.dumps(m))`,
      ],
      { input: zip, encoding: "utf8" },
    ),
  );
  expect(result.annotations).toEqual(b.annotations);
  expect(result.completion).toEqual(state);
  expect(JSON.stringify(b)).toBe(before);
});
test("ZIP rejects incomplete/active batches and oversized answers without changing evidence", () => {
  expect(() => completedReviewZip(fixture, state)).toThrow("completed");
  expect(() =>
    completedReviewZip(completed(), { ...state, phase: "active" }),
  ).toThrow("completed");
  const b = completed();
  b.annotations = Array.from({ length: 4500 }, (_, i) => ({
    ...b.annotations[0],
    revision: i + 1,
    labels: { ...b.annotations[0].labels, notes: "x".repeat(2000) },
  })).concat(b.annotations.slice(1));
  expect(() => completedReviewZip(b, state)).toThrow("8 MB");
});

test("ZIP refuses private paths without rewriting answers or source provenance", () => {
  const b = completed();
  b.annotations[0].labels.notes = "/Users/example/private";
  expect(() => completedReviewZip(b, state)).toThrow("private path");
  expect(b.annotations[0].labels.notes).toBe("/Users/example/private");
});
