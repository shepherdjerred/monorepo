import type {
  MergeTrainMember,
  MergeTrainOutcome,
  MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { MergeError } from "./scheduler.ts";

type SplitChild = { members: MergeTrainMember[]; reason: string };

function splitChild(
  members: readonly MergeTrainMember[],
  reason: string,
): SplitChild {
  return {
    reason,
    members: members.map((member) => ({
      ...member,
      status: "included",
      expectedTreeSha: null,
      githubRequestId: null,
      landedCommits: [],
      reason: undefined,
    })),
  };
}

export function splitForBisect(
  parent: MergeTrainStatus,
  members: readonly MergeTrainMember[],
  isolateBatchId?: string,
): [SplitChild, SplitChild] {
  if (members.length < 2) {
    throw new MergeError(
      "Cannot bisect a merge train with fewer than 2 members",
    );
  }
  // Only the root can try a skewed split. Keep halving on subsequent failures
  // so inaccurate hints cannot turn a bisection into one run per batch.
  if (
    isolateBatchId !== undefined &&
    parent.parentTrainId === null &&
    parent.incidentId === undefined &&
    members.length >= 3
  ) {
    const isolated = members.filter((m) => m.batchId === isolateBatchId);
    if (isolated.length === 1 && isolated[0]?.status === "included") {
      return [
        splitChild(
          members.filter((m) => m.batchId !== isolateBatchId),
          `Verifying ${parent.id} without ${isolateBatchId}`,
        ),
        splitChild(
          isolated,
          `Verifying ${isolateBatchId} separately from ${parent.id}`,
        ),
      ];
    }
  }
  const mid = Math.floor(members.length / 2);
  return [
    splitChild(members.slice(0, mid), `Bisected left half of ${parent.id}`),
    splitChild(members.slice(mid), `Bisected right half of ${parent.id}`),
  ];
}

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
