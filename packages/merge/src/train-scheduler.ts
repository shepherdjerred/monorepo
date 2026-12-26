import {
  MergeTrainWorkSchema,
  type MergeTrainWork,
  type MergeTrainConfig,
  type MergeTrainMember,
  type MergeTrainOutcome,
  type MergeTrainState,
  type MergeTrainStatus,
  type MergeTrainWorkKind,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { MergeError } from "./scheduler.ts";
import { applyEject, applyStaleBase } from "./train-reassemble.ts";

export function trainOwnsMain(state: MergeTrainState): boolean {
  return state === "landing" || state === "reconciling" || state === "unknown";
}

export function trainTerminal(state: MergeTrainState): boolean {
  return (
    state === "landed" ||
    state === "merged" ||
    state === "bisected" ||
    state === "failed" ||
    state === "cancelled"
  );
}

/** Superseded intermediate main pushes are covered by a later main push and are
 * not actionable; failed, missing, and ambiguous main proofs still require review. */
export function trainNeedsAction(
  change: Pick<MergeTrainStatus, "state" | "mainPipeline">,
): boolean {
  return (
    change.state === "unknown" ||
    (change.state === "merged" &&
      change.mainPipeline !== undefined &&
      change.mainPipeline.status !== "success" &&
      change.mainPipeline.status !== "superseded")
  );
}

export function trainClaimKind(
  status: MergeTrainStatus,
  branchCleaned: boolean,
): MergeTrainWorkKind {
  if (status.state === "landed" || trainOwnsMain(status.state))
    return "reconcile";
  if (
    !branchCleaned &&
    status.branchName !== null &&
    trainTerminal(status.state)
  )
    return "cleanup";
  if (status.state === "ready") return "land";
  if (status.state === "verifying") return "verify";
  if (status.state === "assembling" || status.state === "coalescing")
    return "assemble";
  throw new MergeError("Merge train is not eligible for work");
}

export function claimTrainSnapshot(
  status: MergeTrainStatus,
  kind: MergeTrainWorkKind,
): MergeTrainStatus {
  if (kind === "assemble") return { ...status, state: "assembling" };
  if (kind === "verify") return { ...status, state: "verifying" };
  if (kind === "land") return { ...status, state: "landing" };
  if (kind === "reconcile" && status.state === "landing") {
    return {
      ...status,
      state: "unknown",
      reason:
        "Lost train landing receipt. Reconciling read-only before releasing main.",
    };
  }
  return status;
}

/** What a claim hands the worker. The worker rejects fields it does not know,
 * so newer ones are left out unless this worker can use them. */
export function trainWork(
  saved: MergeTrainStatus,
  kind: MergeTrainWork["kind"],
  config: MergeTrainConfig,
  extra: Pick<MergeTrainWork, "undispatched" | "siblingLandedTip">,
): MergeTrainWork {
  return MergeTrainWorkSchema.parse({
    id: saved.id,
    attempt: saved.attempt,
    revision: saved.revision,
    flakeRetries: saved.flakeRetries,
    flakeRetryEnabled: config.flakeRetryEnabled,
    // Left out when off, so a worker from before ejecting still parses this.
    ...(config.ejectEnabled
      ? {
          ejectEnabled: true,
          ...(saved.infraRetries === undefined
            ? {}
            : { infraRetries: saved.infraRetries }),
        }
      : {}),
    ...(saved.incidentId === undefined ? {} : { incidentId: saved.incidentId }),
    kind,
    baseSha: saved.baseSha,
    branchName: saved.branchName,
    trainSha: saved.trainSha,
    members: saved.members,
    landedAt: saved.landedAt,
    ...(extra.undispatched === undefined
      ? {}
      : { undispatched: extra.undispatched }),
    ...(extra.siblingLandedTip === undefined
      ? {}
      : { siblingLandedTip: extra.siblingLandedTip }),
  });
}

export function includedTrainMembers(
  status: MergeTrainStatus,
): MergeTrainMember[] {
  return status.members.filter((member) => member.status === "included");
}

function resetMemberForBisect(member: MergeTrainMember): MergeTrainMember {
  return {
    ...member,
    status: "included",
    expectedTreeSha: null,
    githubRequestId: null,
    landedCommits: [],
    reason: undefined,
  };
}

export function splitForBisect(
  members: readonly MergeTrainMember[],
): [MergeTrainMember[], MergeTrainMember[]] {
  if (members.length < 2) {
    throw new MergeError(
      "Cannot bisect a merge train with fewer than 2 members",
    );
  }
  const mid = Math.floor(members.length / 2);
  return [
    members.slice(0, mid).map((member) => resetMemberForBisect(member)),
    members.slice(mid).map((member) => resetMemberForBisect(member)),
  ];
}

function applyAssembled(
  status: MergeTrainStatus,
  outcome: Extract<MergeTrainOutcome, { kind: "assembled" }>,
): MergeTrainStatus {
  const treeByBatch = new Map(
    outcome.included.map((entry) => [entry.batchId, entry.expectedTreeSha]),
  );
  const evictedByBatch = new Map(
    outcome.evicted.map((entry) => [entry.batchId, entry.reason]),
  );
  const members: MergeTrainMember[] = status.members.map((member) => {
    const evictionReason = evictedByBatch.get(member.batchId);
    if (evictionReason !== undefined) {
      return {
        ...member,
        status: "evicted_conflict",
        expectedTreeSha: null,
        reason: evictionReason,
      };
    }
    const expectedTreeSha = treeByBatch.get(member.batchId) ?? null;
    if (expectedTreeSha === null) return member;
    return { ...member, status: "included", expectedTreeSha };
  });
  return {
    ...status,
    state: "verifying",
    baseSha: outcome.baseSha,
    branchName: outcome.branchName,
    trainSha: outcome.trainSha,
    members,
    reason: `Verifying ${String(outcome.included.length)} batch(es) on ${outcome.branchName}`,
  };
}

function applyMemberLandResults(
  members: readonly MergeTrainMember[],
  results: Extract<
    MergeTrainOutcome,
    { kind: "landed" | "merged" }
  >["memberResults"],
): MergeTrainMember[] {
  const byBatch = new Map(results.map((entry) => [entry.batchId, entry]));
  return members.map((member) => {
    const entry = byBatch.get(member.batchId);
    if (entry === undefined) return member;
    return {
      ...member,
      status: entry.status,
      landedCommits: entry.commits,
      githubRequestId:
        entry.githubRequestId === undefined
          ? member.githubRequestId
          : entry.githubRequestId,
      ...(entry.reason === undefined ? {} : { reason: entry.reason }),
    };
  });
}

function applyLanding(
  status: MergeTrainStatus,
  outcome: Extract<MergeTrainOutcome, { kind: "landed" | "merged" }>,
): MergeTrainStatus {
  const members = applyMemberLandResults(status.members, outcome.memberResults);
  // A train that put nothing on main has no main commit to prove.
  if (outcome.memberResults.every((item) => item.status !== "landed")) {
    const rejected = outcome.memberResults.find(
      (item) => item.status === "needs_action",
    );
    const cause =
      rejected?.reason === undefined
        ? ""
        : ` ${rejected.batchId}: ${rejected.reason}`;
    return {
      ...status,
      state: "failed",
      reason: `No batch from this train landed on main.${cause}`.slice(0, 2000),
      members,
    };
  }
  return {
    ...status,
    state: outcome.kind,
    reason: outcome.kind === "landed" ? outcome.reason : null,
    members,
    ...(outcome.mainPipeline === undefined
      ? {}
      : { mainPipeline: outcome.mainPipeline }),
  };
}

function validateTrainTransition(
  kind: MergeTrainWorkKind,
  outcome: MergeTrainOutcome,
): void {
  if (
    kind === "assemble" &&
    !["assembled", "all-evicted", "stale-base", "pending"].includes(
      outcome.kind,
    )
  ) {
    throw new MergeError("Invalid assemble train outcome");
  }
  if (
    kind === "verify" &&
    !["pending", "verified", "ci-failed", "stale-base", "eject"].includes(
      outcome.kind,
    )
  ) {
    throw new MergeError("Invalid verify train outcome");
  }
  if (
    kind === "land" &&
    !["pending", "stale-base", "landed", "merged", "unknown"].includes(
      outcome.kind,
    )
  ) {
    throw new MergeError("Invalid land train outcome");
  }
  if (
    kind === "reconcile" &&
    !["pending", "landed", "merged", "unknown"].includes(outcome.kind)
  ) {
    throw new MergeError("Invalid reconcile train outcome");
  }
  if (kind === "cleanup" && outcome.kind !== "cleaned") {
    throw new MergeError("Invalid cleanup train outcome");
  }
}

function applyAllEvicted(
  status: MergeTrainStatus,
  outcome: Extract<MergeTrainOutcome, { kind: "all-evicted" }>,
): MergeTrainStatus {
  const byBatch = new Map(
    outcome.evicted.map((item) => [item.batchId, item.reason]),
  );
  return {
    ...status,
    state: "failed",
    reason: outcome.reason,
    members: status.members.map((member) => {
      const reason = byBatch.get(member.batchId);
      return reason === undefined
        ? member
        : {
            ...member,
            status: "evicted_conflict",
            expectedTreeSha: null,
            reason,
          };
    }),
  };
}

function applyCiFailed(
  status: MergeTrainStatus,
  outcome: Extract<MergeTrainOutcome, { kind: "ci-failed" }>,
): MergeTrainStatus {
  const active = includedTrainMembers(status);
  const nextState: MergeTrainState = active.length > 1 ? "bisected" : "failed";
  const memberStatus = nextState === "bisected" ? "bisected" : "needs_action";
  return {
    ...status,
    state: nextState,
    reason: outcome.reason,
    members: status.members.map((member) =>
      member.status === "included"
        ? { ...member, status: memberStatus, reason: outcome.reason }
        : member,
    ),
    ...(outcome.pipelineUrl === undefined
      ? {}
      : { pipelineUrl: outcome.pipelineUrl }),
    ...(outcome.ci === undefined ? {} : { ci: outcome.ci }),
  };
}

function applyPendingOrVerified(
  status: MergeTrainStatus,
  kind: MergeTrainWorkKind,
  outcome: Extract<MergeTrainOutcome, { kind: "pending" | "verified" }>,
): MergeTrainStatus {
  if (outcome.kind === "pending") {
    return kind === "land"
      ? { ...status, state: "ready", reason: outcome.reason }
      : {
          ...status,
          reason: outcome.reason,
          ...(outcome.pipelineUrl === undefined
            ? {}
            : { pipelineUrl: outcome.pipelineUrl }),
        };
  }
  return {
    ...status,
    state: "ready",
    reason:
      "Combined train verification passed; awaiting main verification to land",
    ...(outcome.pipelineUrl === undefined
      ? {}
      : { pipelineUrl: outcome.pipelineUrl }),
    ...(outcome.ci === undefined ? {} : { ci: outcome.ci }),
  };
}

export function applyTrainOutcome(
  status: MergeTrainStatus,
  kind: MergeTrainWorkKind,
  outcome: MergeTrainOutcome,
): MergeTrainStatus {
  validateTrainTransition(kind, outcome);
  switch (outcome.kind) {
    case "assembled":
      return applyAssembled(status, outcome);
    case "all-evicted":
      return applyAllEvicted(status, outcome);
    case "pending":
    case "verified":
      return applyPendingOrVerified(status, kind, outcome);
    case "ci-failed":
      return applyCiFailed(status, outcome);
    case "eject":
      return applyEject(status, outcome);
    case "stale-base":
      return applyStaleBase(status, outcome);
    case "landed":
    case "merged":
      return applyLanding(status, outcome);
    case "unknown":
      return {
        ...status,
        state: "unknown",
        reason: outcome.reason,
        ...(outcome.memberResults === undefined
          ? {}
          : {
              members: applyMemberLandResults(
                status.members,
                outcome.memberResults,
              ),
            }),
      };
    case "cleaned":
      return status;
  }
}
