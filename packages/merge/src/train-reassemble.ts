import type {
  MergeTrainMember,
  MergeTrainOutcome,
  MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { MergeError } from "./scheduler.ts";

/** The same train on a new branch: its included members assemble again. */
function reassembled(
  status: MergeTrainStatus,
  baseSha: string,
  reason: string,
): MergeTrainStatus {
  return {
    ...status,
    state: "assembling",
    attempt: status.attempt + 1,
    baseSha,
    branchName: null,
    trainSha: null,
    pipelineUrl: undefined,
    ci: undefined,
    reason,
    members: status.members.map((member) =>
      member.status === "included"
        ? { ...member, expectedTreeSha: null }
        : member,
    ),
  };
}

export function applyStaleBase(
  status: MergeTrainStatus,
  outcome: Extract<MergeTrainOutcome, { kind: "stale-base" }>,
): MergeTrainStatus {
  return {
    ...reassembled(status, outcome.newBaseSha, outcome.reason),
    flakeRetries: status.flakeRetries + (outcome.flakeRetry === true ? 1 : 0),
    ...(outcome.infraRetry === true
      ? { infraRetries: (status.infraRetries ?? 0) + 1 }
      : {}),
  };
}

/** The named members leave; the rest assemble again as this same train. */
export function applyEject(
  status: MergeTrainStatus,
  outcome: Extract<MergeTrainOutcome, { kind: "eject" }>,
): MergeTrainStatus {
  const reasons = new Map(
    outcome.evicted.map((item) => [item.batchId, item.reason]),
  );
  const included = new Set(
    status.members
      .filter((member) => member.status === "included")
      .map((member) => member.batchId),
  );
  if ([...reasons.keys()].some((batchId) => !included.has(batchId))) {
    throw new MergeError("Ejected batch is not in this merge train");
  }
  const members = status.members.map((member): MergeTrainMember => {
    const reason = reasons.get(member.batchId);
    return reason === undefined
      ? member
      : { ...member, status: "needs_action", expectedTreeSha: null, reason };
  });
  if (reasons.size < included.size) {
    return reassembled(
      { ...status, members },
      outcome.newBaseSha,
      outcome.reason,
    );
  }
  return {
    ...status,
    state: "failed",
    reason: outcome.reason,
    members,
    ...(outcome.pipelineUrl === undefined
      ? {}
      : { pipelineUrl: outcome.pipelineUrl }),
  };
}

/**
 * A train that has not started assembling, without one batch. The train is
 * cancelled when that was its last one.
 */
export function withoutBatch(
  status: MergeTrainStatus,
  batchId: string,
  reason: string,
): MergeTrainStatus {
  const members = status.members.map((member): MergeTrainMember =>
    member.batchId === batchId
      ? { ...member, status: "aborted", expectedTreeSha: null, reason }
      : member,
  );
  return members.some((member) => member.status === "included")
    ? { ...status, members }
    : { ...status, members, state: "cancelled", reason };
}
