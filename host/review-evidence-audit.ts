/** Read-only local inventory. No credentials, network, labels rewritten or training. */
import { constants } from "node:fs";
import { lstat, readdir, open } from "node:fs/promises";
import { join } from "node:path";
import { CompletedDatasets } from "./completed-datasets";
import { ReviewInbox } from "./review-inbox";
import { ReviewCompletionLog } from "./review-completions";
import {
  completionRequestSchema,
  completionReceiptSchema,
  matchesReceipt,
} from "../shared/verification-batch";
import {
  latestAnnotation,
  hasReviewedAbilityAnswer,
  type VerificationBundle,
} from "../shared/verification";
const datasetName = /^[a-f0-9]{64}\.[a-fA-F0-9-]{36}$/;
async function inventory(root: string, limit: number) {
  try {
    const stat = await lstat(root);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw Error("Private review directory required");
    const entries = await readdir(root, { withFileTypes: true });
    if (entries.length > limit)
      throw Error("Review inventory exceeds its bound");
    return entries;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}
async function readReceipt(root: string, name: string) {
  const file = await open(
    join(root, name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 20000)
      throw Error("Invalid completion log");
    return JSON.parse((await file.readFile()).toString());
  } finally {
    await file.close();
  }
}
function labelScope(bundle: VerificationBundle) {
  const countedFrames = { ally: 0, enemy: 0, unassigned: 0 },
    pointAnchorRecords: Record<string, number> = {};
  const selectedRegionAnswers: Record<string, number> = {};
  let selectedRegionFrames = 0;
  let latestPointSets = 0,
    partialOrUnspecifiedPointSets = 0,
    rawTemporalHistoryValues = 0,
    explicitReviewedTemporalHistoryValues = 0;
  for (const f of bundle.frames) {
    const a = latestAnnotation(bundle, f.id)!;
    if (f.regionReview) {
      selectedRegionFrames++;
      for (const answer of a.labels.regionAnswers ?? [])
        selectedRegionAnswers[answer.classification] =
          (selectedRegionAnswers[answer.classification] ?? 0) + 1;
    }
    for (const team of ["ally", "enemy", "unassigned"] as const)
      if (a.labels.minions[team].certainty === "counted") countedFrames[team]++;
    const location = a.labels.localization;
    if (location) {
      latestPointSets++;
      if (location.coverage === undefined || location.coverage === "partial")
        partialOrUnspecifiedPointSets++;
      for (const p of location.points) {
        const key = `${p.target}/${p.anchor}`;
        pointAnchorRecords[key] = (pointAnchorRecords[key] ?? 0) + 1;
      }
    }
  }
  for (const a of bundle.annotations)
    for (const key of ["Q", "W", "E", "R"] as const) {
      if (["observed", "not_observed"].includes(a.labels.abilities[key]))
        rawTemporalHistoryValues++;
      if (hasReviewedAbilityAnswer(a, key))
        explicitReviewedTemporalHistoryValues++;
    }
  return {
    countedFrames,
    latestPointSets,
    partialOrUnspecifiedPointSets,
    pointAnchorRecords,
    rawTemporalHistoryValues,
    explicitReviewedTemporalHistoryValues,
    selectedRegionFrames,
    selectedRegionAnswers,
    regionalInterpretation:
      "Selected candidates only; classification does not label box bounds, whole-image counts, anchors or unmarked areas. Skipped and obscured/multiple/unsure answers are not negatives.",
    interpretation:
      "Anchor records are not object counts; unmarked/unspecified points do not imply absence. Counts remain independent. Historical temporal values need explicit clip-review metadata.",
  };
}
export async function auditReviewEvidence(root: string) {
  const verification = join(root, "bot", "verification"),
    inbox = new ReviewInbox(join(verification, "inbox")),
    completions = new ReviewCompletionLog(
      join(verification, "completions"),
      inbox,
    ),
    datasets = new CompletedDatasets(
      join(verification, "completed-datasets"),
      inbox,
      completions,
    );
  const accepted = [],
    invalidDatasets: string[] = [],
    receiptOnly = [],
    invalidReceipts: string[] = [],
    acceptedIds = new Map<string, string>();
  const packets = await inbox.list();
  let partialDatasetEntries = 0,
    partialReceiptEntries = 0;
  for (const entry of await inventory(datasets.root, 64)) {
    if (!datasetName.test(entry.name)) {
      partialDatasetEntries++;
      continue;
    }
    try {
      const { receipt, bundle } = await datasets.inspect(entry.name);
      accepted.push({
        reviewId: receipt.reviewId,
        completionId: receipt.completionId,
        reviewerId: receipt.reviewerId,
        frameCount: receipt.frameCount,
        annotationCount: receipt.annotationCount,
        archiveSha256: receipt.zipSha256,
        bytes: receipt.bytes,
        acceptedAt: receipt.acceptedAt,
        originalMediaAndCompletionVerified: true,
        labelScope: labelScope(bundle),
      });
      acceptedIds.set(entry.name, receipt.completionId);
    } catch {
      invalidDatasets.push(entry.name);
    }
  }
  for (const entry of await inventory(completions.root, 1024)) {
    if (
      !entry.name.endsWith(".json") ||
      !datasetName.test(entry.name.slice(0, -5))
    ) {
      partialReceiptEntries++;
      continue;
    }
    try {
      const log = await readReceipt(completions.root, entry.name),
        request = completionRequestSchema.parse(log.request),
        receipt = completionReceiptSchema.parse(log.receipt);
      const packet = packets.find((p) => p.packetId === request.packetId);
      if (
        entry.name !== `${request.packetId}.${request.reviewerId}.json` ||
        !matchesReceipt(request, receipt) ||
        !packet ||
        packet.sha256 !== request.packetSha256 ||
        packet.reviewId !== request.reviewId ||
        packet.frameCount !== request.frameCount ||
        request.annotationCount < request.frameCount
      )
        throw Error();
      if (acceptedIds.get(entry.name.slice(0, -5)) !== request.completionId)
        receiptOnly.push({
          reviewId: request.reviewId,
          completionId: request.completionId,
          reviewerId: request.reviewerId,
          frameCount: request.frameCount,
          annotationCount: request.annotationCount,
          humanAnswersAvailable: false as const,
        });
    } catch {
      invalidReceipts.push(entry.name);
    }
  }
  return {
    schema: 1,
    operation: "read_only_review_evidence_audit",
    acceptedDatasets: accepted,
    receiptOnly,
    invalidDatasets,
    invalidReceipts,
    partialDatasetEntries,
    partialReceiptEntries,
    dataAvailability:
      accepted.length > 0
        ? "validated_archives_available"
        : "no_validated_answer_archives",
    trainingStarted: false,
    filesChanged: false,
  };
}
