import {
  isRepairCandidate,
  MERGE_REPAIR_HINT_TTL_SECONDS,
  type MergeMember,
  type MergeRepairHint,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import type { MergeTrainStatus } from "@shepherdjerred/ops-model/merge-train.ts";

// Match the worker's complete verification diagnosis. Never search a log
// excerpt for a PR number. A format change simply stops early advice.
const diagnosis =
  /^Merge Train CI #([1-9]\d{0,14}) failed(?: early)? \((?:ci-complete, )?verify\)\. Likely culprit: #([1-9]\d{0,14}) \([^()\p{Cc}]+\)$/u;

function matchesMember(
  train: MergeTrainStatus,
  status: "bisected" | "included",
  batchId: string,
  head: MergeMember,
) {
  const matches = train.members.filter((entry) =>
    entry.members.some((member) => member.pr === head.pr),
  );
  const [entry] = matches;
  return (
    matches.length === 1 &&
    entry?.batchId === batchId &&
    entry.status === status &&
    entry.members.length === 1 &&
    entry.members[0]?.headSha === head.headSha
  );
}

function suspectPipeline(
  parent: MergeTrainStatus,
  batchId: string,
  head: MergeMember,
) {
  if (
    parent.state !== "bisected" ||
    !parent.terminal ||
    parent.incidentId !== undefined ||
    parent.pipelineUrl === undefined ||
    !matchesMember(parent, "bisected", batchId, head)
  )
    return;
  const match = diagnosis.exec(parent.reason ?? "");
  if (
    match === null ||
    Number(match[2]) !== head.pr ||
    new URL(parent.pipelineUrl).pathname !==
      "/repos/1/pipeline/" + String(match[1])
  )
    return;
  return Number(match[1]);
}

function activeChild(child: MergeTrainStatus, nowMs: number) {
  // A cleanup or later claim can change updatedAt. The split and child
  // creation are atomic, so only createdAt bounds the age of the signal.
  const age = nowMs - Date.parse(child.createdAt);
  return (
    !child.terminal &&
    !child.needsAction &&
    child.attempt === 1 &&
    child.incidentId === undefined &&
    (child.state === "assembling" || child.state === "verifying") &&
    age >= 0 &&
    age < MERGE_REPAIR_HINT_TTL_SECONDS * 1000
  );
}

/** Read-only projection. A missing parent in the bounded history is fine. */
export function repairHints(
  batches: readonly MergeStatus[],
  trains: readonly MergeTrainStatus[],
  nowMs: number,
): MergeRepairHint[] {
  const byId = new Map(trains.map((train) => [train.id, train]));
  const hints: MergeRepairHint[] = [];
  for (const batch of batches) {
    const [head] = batch.members;
    if (
      head === undefined ||
      batch.trainId === undefined ||
      !isRepairCandidate(batch)
    )
      continue;
    const child = byId.get(batch.trainId);
    if (child === undefined) continue;
    if (
      child.parentTrainId === null ||
      !activeChild(child, nowMs) ||
      !matchesMember(child, "included", batch.id, head)
    )
      continue;
    const parent = byId.get(child.parentTrainId);
    if (parent === undefined || parent.baseSha !== child.baseSha) continue;
    const pipeline = suspectPipeline(parent, batch.id, head);
    if (pipeline === undefined) continue;
    hints.push({
      batchId: batch.id,
      attempt: batch.attempt,
      trainId: child.id,
      parentTrainId: parent.id,
      pr: head.pr,
      headSha: head.headSha,
      pipeline,
      failedAt: child.createdAt,
    });
  }
  return hints;
}
