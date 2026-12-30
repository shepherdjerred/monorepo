import type {
  MergeMainCoverageTarget,
  MergeMutation,
  MergeOutcome,
  MergeState,
  MergeStatus,
  MergeWork,
} from "@shepherdjerred/ops-model/merge.ts";

// A positive Hub Experiment and provider-enforced fencing are prerequisites
// for any future grouping write. No operator or environment switch grants it.
export const automaticGrouping = {
  mode: "observation only",
  minimum: 5,
  maximum: 10,
} as const;

export class MergeError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 409,
  ) {
    super(message);
  }
}

function ownsMain(state: MergeState): boolean {
  return (
    state === "dispatching" || state === "reconciling" || state === "unknown"
  );
}

export function waitSatisfied(status: MergeStatus, after: number): boolean {
  return status.terminal || (status.needsAction && status.attempt > after);
}

/** Superseded intermediate main pushes and failed pushes later covered by a
 * green main push are not actionable; uncovered failed, missing, and ambiguous
 * main proofs still require review. */
export function batchNeedsAction(
  change: Pick<MergeStatus, "state" | "mainPipeline">,
): boolean {
  return (
    change.state === "needs-action" ||
    change.state === "unknown" ||
    (change.state === "merged" &&
      change.mainPipeline !== undefined &&
      change.mainPipeline.status !== "success" &&
      change.mainPipeline.status !== "superseded" &&
      change.mainPipeline.status !== "covered-by-later-main")
  );
}

/** Transitions a merged batch whose exact main push failed to
 * `covered-by-later-main` once a later green main push covers its commits,
 * preserving the original failure evidence for auditability. */
export function markCoveredByLaterMain(
  status: MergeStatus,
  coveredBy: MergeMainCoverageTarget,
): MergeStatus {
  if (
    status.state !== "merged" ||
    status.mainPipeline?.status !== "failed" ||
    status.commits.length === 0
  ) {
    throw new MergeError(
      "Only a merged batch with a failed main pipeline can be marked covered",
    );
  }
  const original = status.mainPipeline;
  const reason =
    `Covered by later green main pipeline #${String(coveredBy.id)} (was: ${original.reason})`.slice(
      0,
      2000,
    );
  return {
    ...status,
    mainPipeline: {
      ...original,
      status: "covered-by-later-main",
      reason,
      coveredBy,
    },
  };
}

/** Only an explicit, fresh retry may change a frozen head. */
export function mutate(
  status: MergeStatus,
  operation: "retry" | "cancel",
  command: MergeMutation,
): MergeStatus {
  if (status.attempt !== command.expectedAttempt)
    throw new MergeError("Stale attempt");
  if (ownsMain(status.state) || status.terminal)
    throw new MergeError("Cannot change a dispatched or terminal batch");
  if (operation === "cancel") {
    if (command.members !== undefined)
      throw new MergeError("Cancellation cannot change batch membership", 400);
    const reason =
      status.state === "needs-action" &&
      status.reason !== null &&
      status.reason !== ""
        ? `Cancelled by operator (was: ${status.reason})`
        : "Cancelled by operator";
    return { ...status, state: "cancelled", reason };
  }
  if (status.state !== "needs-action")
    throw new MergeError("Only a blocked batch can be retried");
  const members = command.members ?? status.members;
  if (
    members.length !== status.members.length ||
    members.some((member, i) => member.pr !== status.members[i]?.pr)
  ) {
    throw new MergeError("Retry must preserve the ordered PRs");
  }
  return {
    ...status,
    state: "queued",
    attempt: status.attempt + 1,
    members,
    prepared: null,
    githubRequestId: null,
    trainId: undefined,
    trainEligibleBaseSha: undefined,
    botRebasePending: undefined,
    reason: null,
    affectedPr: undefined,
    pipelineUrl: undefined,
    ci: undefined,
  };
}

export function claimKind(state: MergeState): MergeWork["kind"] {
  if (state === "landed" || ownsMain(state)) return "reconcile";
  if (state === "ready") return "dispatch";
  if (state === "queued" || state === "checking") return "prepare";
  throw new MergeError("Batch is not eligible for work");
}

export function claimSnapshot(
  status: MergeStatus,
  kind: MergeWork["kind"],
): MergeStatus {
  if (kind !== "reconcile" && status.mode === "automatic") {
    throw new MergeError("Automatic grouping is " + automaticGrouping.mode);
  }
  if (kind === "prepare") return { ...status, state: "checking" };
  if (kind === "dispatch") return { ...status, state: "dispatching" };
  if (status.state === "dispatching") {
    return {
      ...status,
      state: "unknown",
      reason: "Lost worker receipt. Checking GitHub before releasing main.",
    };
  }
  return status;
}

function validateTransition(
  kind: MergeWork["kind"],
  outcome: MergeOutcome,
  status: MergeStatus,
): void {
  if (
    kind === "prepare" &&
    ![
      "pending",
      "ready",
      "needs-train",
      "needs-action",
      "unauthorized",
    ].includes(outcome.kind)
  ) {
    throw new MergeError("Preparation must precede any GitHub write");
  }
  if (
    kind === "reconcile" &&
    !["pending", "landed", "merged", "unknown", "rejected"].includes(
      outcome.kind,
    )
  ) {
    throw new MergeError("Reconciliation requires provider readback");
  }
  if (
    kind === "dispatch" &&
    (outcome.kind === "ready" || outcome.kind === "rejected")
  ) {
    throw new MergeError("Unexpected dispatch receipt");
  }
  if (outcome.kind === "rejected" && status.githubRequestId === null) {
    throw new MergeError("A rejection requires a known provider request");
  }
  if (
    status.state === "landed" &&
    outcome.kind !== "landed" &&
    outcome.kind !== "merged"
  ) {
    throw new MergeError(
      "An acknowledged GitHub landing cannot be rolled back",
    );
  }
}

function withEvidence(status: MergeStatus, outcome: MergeOutcome): MergeStatus {
  const affectedPr = "affectedPr" in outcome ? outcome.affectedPr : undefined;
  if (
    affectedPr !== undefined &&
    !status.members.some((member) => member.pr === affectedPr)
  ) {
    throw new MergeError("Evidence references a PR outside the batch");
  }
  return {
    ...status,
    reason: "reason" in outcome ? outcome.reason : null,
    affectedPr,
    pipelineUrl:
      "pipelineUrl" in outcome ? outcome.pipelineUrl : status.pipelineUrl,
    ci:
      "ci" in outcome
        ? outcome.ci
        : "pipelineUrl" in outcome && outcome.pipelineUrl !== status.pipelineUrl
          ? undefined
          : status.ci,
  };
}

function confirmLanding(
  next: MergeStatus,
  outcome: Extract<MergeOutcome, { kind: "merged" | "landed" }>,
): MergeStatus {
  if (
    outcome.commits.length !== next.members.length ||
    new Set(outcome.commits).size !== next.members.length ||
    next.commits.some((commit, index) => commit !== outcome.commits[index])
  ) {
    throw new MergeError("Expected one immutable confirmed commit per PR");
  }
  const proof = outcome.mainPipeline;
  if (outcome.kind === "merged" && (!proof || proof.status === "pending")) {
    throw new MergeError("Main pipeline proof is unresolved");
  }
  if (
    proof?.status === "success" &&
    (proof.id === undefined || proof.url === undefined)
  ) {
    throw new MergeError("A successful main pipeline must be identified");
  }
  return {
    ...next,
    state: outcome.kind,
    commits: outcome.commits,
    mainPipeline: proof,
  };
}

function applyReadyOutcome(
  status: MergeStatus,
  next: MergeStatus,
  outcome: Extract<MergeOutcome, { kind: "ready" }>,
): MergeStatus {
  if ((status.mode === "single") !== (outcome.prepared.stackNumber === null)) {
    throw new MergeError("Prepared stack does not match submission mode");
  }
  return {
    ...next,
    state: "ready",
    prepared: outcome.prepared,
    trainEligibleBaseSha: undefined,
  };
}

/**
 * Pending, unauthorized and needs-action on dispatch certify no write was issued.
 * An uncertain write can only be reconciled, never prepared or sent again.
 */
export function applyOutcome(
  status: MergeStatus,
  kind: MergeWork["kind"],
  outcome: MergeOutcome,
): MergeStatus {
  validateTransition(kind, outcome, status);
  const next = withEvidence(status, outcome);
  switch (outcome.kind) {
    case "ready":
      return applyReadyOutcome(status, next, outcome);
    case "needs-train":
      return {
        ...next,
        state: "queued",
        prepared: null,
        trainEligibleBaseSha: outcome.baseSha,
      };
    case "submitted":
      return {
        ...next,
        state: "reconciling",
        githubRequestId: outcome.githubRequestId,
      };
    case "landed":
    case "merged":
      return confirmLanding(next, outcome);
    case "unknown":
      return { ...next, state: "unknown" };
    case "unauthorized":
      if (status.producer === undefined || status.githubRequestId !== null)
        throw new MergeError("Only unsubmitted producer work can be denied");
      return { ...next, state: "cancelled" };
    case "rejected":
    case "needs-action":
      return { ...next, state: "needs-action" };
    case "pending":
      if (kind === "reconcile")
        return {
          ...next,
          state: status.githubRequestId === null ? "unknown" : "reconciling",
        };
      return { ...next, state: "queued", prepared: null };
  }
}

/** An observation never reserves or restacks the independent PRs. */
export function candidateGroup(ready: readonly MergeStatus[], baseSha: string) {
  const eligible = ready
    .filter(
      (item) =>
        item.mode === "single" &&
        item.state === "ready" &&
        item.incidentId === undefined &&
        item.prepared?.baseSha === baseSha,
    )
    .slice(0, automaticGrouping.maximum);
  if (eligible.length < automaticGrouping.minimum) return [];
  return eligible.map(({ id, attempt, members }) => ({ id, attempt, members }));
}
