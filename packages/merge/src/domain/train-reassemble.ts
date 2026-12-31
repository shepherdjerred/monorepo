import {
  MAX_TRAIN_MEMBERS,
  type MergeTrainMember,
  type MergeTrainOutcome,
  type MergeTrainStatus,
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

/** Share the actual isolation decision with the event writer. */
export function acceptedIsolation(
  parent: MergeTrainStatus,
  members: readonly MergeTrainMember[],
  isolateBatchId?: string,
): MergeTrainMember | undefined {
  if (
    isolateBatchId === undefined ||
    parent.incidentId !== undefined ||
    members.length < 3 ||
    // Halving three batches already tests the first one alone. A hint can
    // choose a different singleton without making either half larger.
    (parent.parentTrainId !== null &&
      (members.length !== 3 || members[0]?.batchId === isolateBatchId))
  )
    return;
  const isolated = members.filter((m) => m.batchId === isolateBatchId);
  return isolated.length === 1 && isolated[0]?.status === "included"
    ? isolated[0]
    : undefined;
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
  // Only the root can try a skewed split. Every child still halves.
  const isolated = acceptedIsolation(parent, members, isolateBatchId);
  if (isolated !== undefined) {
    return [
      splitChild(
        members.filter((m) => m.batchId !== isolated.batchId),
        `Verifying ${parent.id} without ${isolated.batchId}`,
      ),
      splitChild(
        [isolated],
        `Verifying ${isolated.batchId} separately from ${parent.id}`,
      ),
    ];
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

function applyStaleBase(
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
function applyEject(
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

export function ordinaryInitialAssembly(status: MergeTrainStatus): boolean {
  return (
    status.state === "assembling" &&
    status.attempt === 1 &&
    status.parentTrainId === null &&
    status.incidentId === undefined &&
    status.members.length > 1 &&
    status.members.length < MAX_TRAIN_MEMBERS &&
    status.members.every((m) => m.status === "included")
  );
}

function applyRefill(
  status: MergeTrainStatus,
  outcome: Extract<MergeTrainOutcome, { kind: "refill" }>,
): MergeTrainStatus {
  const byId = new Map(
    outcome.evicted.map((item) => [item.batchId, item.reason]),
  );
  if (
    !ordinaryInitialAssembly(status) ||
    status.revision !== 2 ||
    byId.size !== outcome.evicted.length ||
    byId.size >= status.members.length ||
    [...byId.keys()].some((id) => !status.members.some((m) => m.batchId === id))
  ) {
    throw new MergeError("Invalid assembly vacancies");
  }
  // There is no published branch yet. Keep the attempt, drop all staged
  // trees and retain the evictions in the history of this train.
  return {
    ...status,
    baseSha: outcome.baseSha,
    members: status.members.map((member): MergeTrainMember => {
      const reason = byId.get(member.batchId);
      return reason === undefined
        ? { ...member, expectedTreeSha: null }
        : {
            ...member,
            status: "evicted_conflict",
            reason,
            expectedTreeSha: null,
          };
    }),
  };
}

export function applyReassemblyOutcome(
  status: MergeTrainStatus,
  outcome: Extract<
    MergeTrainOutcome,
    { kind: "refill" | "eject" | "stale-base" }
  >,
): MergeTrainStatus {
  switch (outcome.kind) {
    case "refill":
      return applyRefill(status, outcome);
    case "eject":
      return applyEject(status, outcome);
    case "stale-base":
      return applyStaleBase(status, outcome);
  }
}
