import {
  stackReceiptName,
  type MergeStackMember,
} from "@shepherdjerred/ops-model/merge-stack.ts";
import type {
  MergeOutcome,
  MergeWork,
} from "@shepherdjerred/ops-model/merge.ts";
import type { GitHubRead } from "#lib/git-spice/merge-stack.ts";
import { isPrVerificationPipeline } from "#lib/woodpecker/ci.ts";
import {
  effectivePrPipeline,
  evaluateReadiness,
  pipelineState,
  requiredChecks,
  type Snapshot,
} from "#lib/ci/readiness.ts";
import { sanitizeText } from "#lib/ci/redaction.ts";

type CandidateMember = Omit<MergeStackMember, "author">;
type StackVerificationIO = {
  read: GitHubRead;
  snapshot: (pr: number) => Promise<Snapshot>;
};

const trainFirstGates = ["ci/merge-conflict", "ci/code-review"] as const;
const gates = [...trainFirstGates, "ci/woodpecker/pr/ci-complete"] as const;

function blocked(reason: string, pr?: number): MergeOutcome {
  return { kind: "needs-action", reason, affectedPr: pr };
}

function checkPipeline(
  snapshot: Snapshot,
  member: CandidateMember,
  combined: string | null,
) {
  const { pipeline } = snapshot;
  if (
    pipeline === null ||
    snapshot.consistent !== true ||
    snapshot.githubFresh !== true ||
    pipeline.commit !== member.headSha ||
    pipeline.status !== "success" ||
    (pipeline.finished ?? 0) <= 0 ||
    !isPrVerificationPipeline(pipeline) ||
    pipeline.ref?.startsWith(`refs/pull/${String(member.pr)}/`) !== true ||
    !pipeline.workflows.some(
      (w) => w.name === "ci-complete" && w.state === "success",
    )
  )
    return {
      kind: "pending",
      reason: "Waiting for completed exact-head CI",
    } as const;
  if (
    combined !== null &&
    !pipeline.workflows.some(
      (w) => w.name === combined && w.state === "success",
    )
  )
    return {
      kind: "needs-action",
      reason: "No integrated CI proof for this stack on current main",
    } as const;
  return null;
}

function checkTrainFirst(snapshot: Snapshot, member: CandidateMember) {
  if (snapshot.consistent !== true || snapshot.githubFresh !== true) {
    return {
      kind: "pending",
      reason: "Waiting for fresh exact-head GitHub evidence",
    } as const;
  }
  const checks = requiredChecks(snapshot);
  for (const gate of trainFirstGates) {
    const check = checks.find((item) => item.name === gate);
    if (check === undefined || check.state === "pending") {
      return { kind: "pending", reason: `Waiting for ${gate}` } as const;
    }
    if (check.state !== "pass") {
      return { kind: "needs-action", reason: `${gate} failed` } as const;
    }
  }
  const effectivePipeline = effectivePrPipeline(snapshot);
  if (
    effectivePipeline !== null &&
    effectivePipeline.commit === member.headSha &&
    pipelineState(effectivePipeline) === "fail"
  ) {
    return {
      kind: "needs-action",
      reason: `Standalone PR pipeline #${String(effectivePipeline.number)} failed`,
    } as const;
  }
  return null;
}

function checkMainGate(
  snapshot: Snapshot,
  member: CandidateMember,
  policy: {
    baseSha: string;
    recovery: boolean;
    trainAdmission: boolean;
    trainFirst: boolean;
  },
  evidence: { affectedPr: number; pipelineUrl: string | undefined },
): MergeOutcome | null {
  const { main, rules } = snapshot;
  if (main.headSha !== policy.baseSha) {
    // Train admission is read-only. A concurrent landing invalidates the
    // snapshot, so check all pinned members again on the new main.
    if (policy.trainFirst)
      return {
        kind: "pending",
        reason: "Main changed during verification. Rechecking the batch.",
        ...evidence,
      };
    return blocked("Main changed during verification", member.pr);
  }
  if (policy.trainAdmission) {
    if (main.state === "red" && !(policy.trainFirst && policy.recovery))
      return {
        kind: "pending",
        reason: "Main is red. No merge will be attempted.",
        ...evidence,
      };
  } else if (
    main.state !== "green" &&
    !(policy.recovery && main.state === "red")
  ) {
    return {
      kind: "pending",
      reason: `Main is ${main.state}. No merge will be attempted.`,
      ...evidence,
    };
  }
  const requiredGates = policy.trainFirst ? trainFirstGates : gates;
  if (
    requiredGates.some(
      (gate) => !rules.checks.some((check) => check.name === gate),
    )
  )
    return blocked(
      "Protected main is missing mandatory merge gates",
      member.pr,
    );
  return null;
}

function pullIdentityMismatch(
  pr: Snapshot["pr"],
  member: CandidateMember,
  trainAdmission: boolean,
): boolean {
  return (
    pr.number !== member.pr ||
    pr.head.sha !== member.headSha ||
    pr.base.ref !== member.baseRef ||
    (!trainAdmission && pr.base.sha !== member.baseSha)
  );
}

function verifyMember(
  snapshot: Snapshot,
  member: CandidateMember,
  policy: {
    baseSha: string;
    combined: string | null;
    recovery: boolean;
    trainAdmission?: boolean;
    trainFirst?: boolean;
  },
): MergeOutcome | null {
  const { pr } = snapshot;
  const {
    baseSha,
    combined,
    recovery,
    trainAdmission = false,
    trainFirst = false,
  } = policy;
  const evidence = {
    affectedPr: member.pr,
    pipelineUrl: snapshot.pipelineUrl ?? undefined,
  };
  if (pullIdentityMismatch(pr, member, trainAdmission))
    return blocked("Pull request head or diff parent changed", member.pr);
  const mainIssue = checkMainGate(
    snapshot,
    member,
    { baseSha, recovery, trainAdmission, trainFirst },
    evidence,
  );
  if (mainIssue !== null) return mainIssue;
  const verdict = evaluateReadiness(
    snapshot,
    member.headSha,
    "first-failure",
    recovery || trainAdmission ? "ignore" : "require",
  );
  if (verdict.outcome !== "ready")
    return {
      kind: verdict.outcome === "waiting" ? "pending" : "needs-action",
      reason: sanitizeText(verdict.reasons.join(" ")).slice(0, 1800),
      ...evidence,
    };
  const issue = trainFirst
    ? checkTrainFirst(snapshot, member)
    : checkPipeline(snapshot, member, combined);
  return issue === null ? null : { ...issue, ...evidence };
}

function stale(
  work: MergeWork,
  member: CandidateMember,
  parent: string,
): MergeOutcome {
  return blocked(
    `PR #${String(member.pr)} at ${member.headSha} needs parent ${parent}. ${work.producer === undefined ? "From the clean owning top worktree with current main, run" : "After the publisher resubmits, run"} toolkit merge retry ${work.id}${work.producer === undefined ? " --refresh" : ""} --expected-attempt ${String(work.attempt)}.`,
    member.pr,
  );
}

/** Hub issues this grant only after checking the active main-ci commander's
 * authorization for a specific recovery PR. A dispatch must also pin the base. */
function canRecover(
  work: MergeWork,
  member: CandidateMember,
  base: string,
): boolean {
  const grant = work.recovery;
  return (
    work.mode === "single" &&
    work.members.length === 1 &&
    grant?.pr === member.pr &&
    grant.headSha === member.headSha &&
    ((work.kind === "prepare" && grant.baseSha === null) ||
      (work.kind === "dispatch" &&
        grant.baseSha === base &&
        work.prepared?.baseSha === base))
  );
}

function elapsed(snapshot: Snapshot, top: number, head: string) {
  const pipeline = snapshot.pipeline;
  if (
    !pipeline ||
    snapshot.pr.number !== top ||
    pipeline.commit !== head ||
    !isPrVerificationPipeline(pipeline)
  )
    return;
  const { started, finished } = pipeline;
  if (
    started === undefined ||
    finished === undefined ||
    started <= 0 ||
    finished < started
  )
    return;
  return {
    startedAt: new Date(started * 1000).toISOString(),
    finishedAt: new Date(finished * 1000).toISOString(),
  };
}

function attachCiWindow(
  outcome: MergeOutcome,
  ci: ReturnType<typeof elapsed>,
): MergeOutcome {
  return outcome.kind === "pending" || outcome.kind === "needs-action"
    ? { ...outcome, ci }
    : outcome;
}

type VerifiedStack = {
  number: number | null;
  members: Omit<MergeStackMember, "author">[];
};

type StackCheckInput = {
  work: MergeWork;
  io: StackVerificationIO;
  stack: VerifiedStack;
  baseSha: string;
  isLinear: (base: string, head: string) => Promise<boolean>;
};

type MemberCheckInput = StackCheckInput & {
  member: CandidateMember;
  top: CandidateMember;
  parent: string;
  index: number;
  needsTrain: boolean;
};

function memberTrainFlags(work: MergeWork) {
  const trainFirst = work.kind === "prepare" && work.trainFirst === true;
  const trainMode =
    trainFirst || (work.kind === "prepare" && work.trainMode === true);
  return { trainFirst, trainMode };
}

function memberNeedsTrain(options: {
  trainFirst: boolean;
  trainMode: boolean;
  priorNeedsTrain: boolean;
  isBehind: boolean;
  mainState: Snapshot["main"]["state"];
}): boolean {
  return (
    options.trainFirst ||
    options.priorNeedsTrain ||
    options.isBehind ||
    (options.trainMode && options.mainState === "pending")
  );
}

async function checkSingleStackMember(input: MemberCheckInput) {
  const { work, io, isLinear, member, top, parent, baseSha, index, stack } =
    input;
  const { trainFirst, trainMode } = memberTrainFlags(work);
  const snapshot = await io.snapshot(member.pr);
  const isBehind =
    snapshot.pr.mergeable_state === "behind" ||
    !(await isLinear(parent, member.headSha));
  if (isBehind && (!trainMode || index > 0)) {
    return { kind: "stop" as const, outcome: stale(work, member, parent) };
  }
  const needsTrain = memberNeedsTrain({
    trainFirst,
    trainMode,
    priorNeedsTrain: input.needsTrain,
    isBehind,
    mainState: snapshot.main.state,
  });
  const combined =
    !needsTrain && stack.number !== null && member.pr === top.pr
      ? stackReceiptName(baseSha, stack.members)
      : null;
  const outcome = verifyMember(snapshot, member, {
    baseSha,
    combined,
    recovery: canRecover(work, member, baseSha),
    trainAdmission: needsTrain,
    trainFirst,
  });
  const ci = elapsed(snapshot, top.pr, top.headSha);
  if (outcome !== null) {
    return { kind: "stop" as const, outcome: attachCiWindow(outcome, ci) };
  }
  return {
    kind: "next" as const,
    needsTrain,
    pipelineUrl: snapshot.pipelineUrl ?? undefined,
    ci,
  };
}

export async function verifyStackMembers(input: StackCheckInput): Promise<
  | { kind: "stop"; outcome: MergeOutcome }
  | {
      kind: "ok";
      needsTrain: boolean;
      pipelineUrl: string | undefined;
      ci: ReturnType<typeof elapsed>;
    }
> {
  const { stack, baseSha } = input;
  const top = stack.members.at(-1);
  if (top === undefined) {
    return {
      kind: "stop",
      outcome: blocked(
        "Expected the submitted open head(s), order and protected trunk",
      ),
    };
  }
  let parent = baseSha;
  let pipelineUrl: string | undefined;
  let ci: ReturnType<typeof elapsed>;
  let needsTrain = false;
  for (const [index, member] of stack.members.entries()) {
    const step = await checkSingleStackMember({
      ...input,
      member,
      top,
      parent,
      index,
      needsTrain,
    });
    if (step.kind === "stop") return step;
    needsTrain = step.needsTrain;
    pipelineUrl = step.pipelineUrl;
    ci = step.ci;
    parent = member.headSha;
  }
  return { kind: "ok", needsTrain, pipelineUrl, ci };
}
