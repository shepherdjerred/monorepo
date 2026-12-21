import {
  readMergeStack,
  stackReceiptName,
  type MergeStackMember,
} from "@shepherdjerred/ops-model/merge-stack.ts";
import type {
  MergeWork,
  MergeOutcome,
  MergePrepared,
} from "@shepherdjerred/ops-model/merge.ts";
import { isPrVerificationPipeline } from "#lib/woodpecker/ci.ts";
import { REPOSITORY } from "#lib/ci/github.ts";
import { z } from "zod";
import { producerMember } from "@shepherdjerred/ops-model/merge-producer.ts";
import { evaluateReadiness, type Snapshot } from "#lib/ci/readiness.ts";
import { sanitizeText } from "#lib/ci/redaction.ts";
import {
  SourceAncestrySchema,
  SourceGitCommitSchema,
} from "#lib/ci/source-proof.ts";
import {
  LandingPullSchema,
  pullPath,
  type GitHubRead,
} from "#lib/git-spice/merge-stack.ts";

export type Verification = {
  read: GitHubRead;
  mergeCommit?: (pr: number) => Promise<string | null>;
  producerLogin?: string | undefined;
  main: () => Promise<string>;
  snapshot: (pr: number) => Promise<Snapshot>;
};
const root = `/repos/${REPOSITORY}`;
const gates = [
  "ci/merge-conflict",
  "ci/code-review",
  "ci/woodpecker/pr/ci-complete",
];
export const commitPath = (sha: string) => `${root}/git/commits/${sha}`;
export const comparisonPath = (base: string, head: string) =>
  `${root}/compare/${base}...${head}`;

function blocked(reason: string, pr?: number): MergeOutcome {
  return { kind: "needs-action", reason, affectedPr: pr };
}

type CandidateMember = Omit<MergeStackMember, "author">;

export class ProducerScopeError extends Error {}
const ObservedRepoSchema = z.object({ full_name: z.string() }).nullable();
const ObservedPullSchema = z.object({
  number: z.int().positive(),
  head: z.object({
    sha: z.string().regex(/^[a-f0-9]{40}$/u),
    ref: z.string(),
    repo: ObservedRepoSchema,
  }),
  base: z.object({ ref: z.string(), repo: ObservedRepoSchema }),
  draft: z.boolean(),
  merged: z.boolean(),
  auto_merge: z.object({}).nullable(),
  user: z.object({ login: z.string(), type: z.string() }),
  state: z.enum(["open", "closed"]),
});

function publisherAllowed(
  work: MergeWork,
  raw: unknown,
  login: string | undefined,
) {
  if (work.producer === undefined) return true;
  if (login === undefined || work.recovery !== undefined) return false;
  // Never convert a transport failure or an unreadable response into a
  // cancellation. Only a definitive mismatch releases a producer reservation.
  const observed = ObservedPullSchema.parse(raw);
  const expected = work.members[0];
  if (observed.number !== expected?.pr) return false;
  const member = producerMember(work.producer, login, raw);
  if (member?.headSha !== expected.headSha) throw new ProducerScopeError();
  return true;
}

async function single(
  work: MergeWork,
  top: MergeWork["members"][number],
  io: Verification,
) {
  const raw = await io.read(pullPath(top.pr));
  if (!publisherAllowed(work, raw, io.producerLogin)) return null;
  const pull = LandingPullSchema.parse(raw);
  if (
    pull.state !== "open" ||
    pull.merged ||
    pull.stack != null ||
    pull.base.ref !== "main" ||
    pull.number !== top.pr ||
    pull.head.sha !== top.headSha
  )
    return null;
  return {
    number: null,
    members: [
      {
        ...top,
        baseRef: pull.base.ref,
        baseSha: pull.base.sha,
        headRef: pull.head.ref,
      },
    ],
  };
}

/** Only accept a whole registered stack, never a prefix selected by PR number alone. */
async function membership(work: MergeWork, io: Verification) {
  const top = work.members.at(-1);
  if (!top || (work.mode === "single") !== (work.members.length === 1))
    return null;
  if (work.mode === "single") {
    return single(work, top, io);
  }
  if (work.producer !== undefined) return null;
  const stack = await readMergeStack(top.pr, io.read);
  if (
    stack?.trunk !== "main" ||
    stack.members.length !== work.members.length ||
    stack.members.some(
      (item, i) =>
        item.pr !== work.members[i]?.pr ||
        item.headSha !== work.members[i].headSha,
    )
  )
    return null;
  return stack;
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

function verifyMember(
  snapshot: Snapshot,
  member: CandidateMember,
  policy: {
    baseSha: string;
    combined: string | null;
    recovery: boolean;
    trainAdmission?: boolean;
  },
): MergeOutcome | null {
  const { pr, main, rules } = snapshot;
  const { baseSha, combined, recovery, trainAdmission = false } = policy;
  const evidence = {
    affectedPr: member.pr,
    pipelineUrl: snapshot.pipelineUrl ?? undefined,
  };
  if (
    pr.number !== member.pr ||
    pr.head.sha !== member.headSha ||
    pr.base.ref !== member.baseRef ||
    (!trainAdmission && pr.base.sha !== member.baseSha)
  )
    return blocked("Pull request head or diff parent changed", member.pr);
  if (main.headSha !== baseSha)
    return blocked("Main changed during verification", member.pr);
  if (trainAdmission) {
    if (main.state === "red")
      return {
        kind: "pending",
        reason: "Main is red. No merge will be attempted.",
        ...evidence,
      };
  } else if (main.state !== "green" && !(recovery && main.state === "red")) {
    return {
      kind: "pending",
      reason: `Main is ${main.state}. No merge will be attempted.`,
      ...evidence,
    };
  }
  if (gates.some((gate) => !rules.checks.some((check) => check.name === gate)))
    return blocked(
      "Protected main is missing mandatory merge gates",
      member.pr,
    );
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
  const issue = checkPipeline(snapshot, member, combined);
  return issue === null ? null : { ...issue, ...evidence };
}

export async function linear(read: GitHubRead, base: string, head: string) {
  const pair = SourceAncestrySchema.parse(
    await read(comparisonPath(base, head)),
  );
  return (
    pair.status === "ahead" &&
    pair.base_commit.sha === base &&
    pair.merge_base_commit.sha === base
  );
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

async function revalidate(
  work: MergeWork,
  io: Verification,
  stack: NonNullable<Awaited<ReturnType<typeof membership>>>,
  baseSha: string,
) {
  const now = await membership(work, io);
  if (
    now?.number !== stack.number ||
    !now.members.every(
      (row, i) =>
        row.baseRef === stack.members[i]?.baseRef &&
        row.baseSha === stack.members[i].baseSha &&
        row.headRef === stack.members[i].headRef,
    ) ||
    (await io.main()) !== baseSha
  )
    return blocked("Candidate changed during verification");

  return null;
}

type MemberCheckInput = {
  work: MergeWork;
  io: Verification;
  member: CandidateMember;
  top: CandidateMember;
  parent: string;
  baseSha: string;
  index: number;
  stack: NonNullable<Awaited<ReturnType<typeof membership>>>;
  needsTrain: boolean;
};

async function checkSingleStackMember(input: MemberCheckInput) {
  const { work, io, member, top, parent, baseSha, index, stack } = input;
  const trainMode = work.kind === "prepare" && work.trainMode === true;
  const snapshot = await io.snapshot(member.pr);
  const isBehind =
    snapshot.pr.mergeable_state === "behind" ||
    !(await linear(io.read, parent, member.headSha));
  if (isBehind && (!trainMode || index > 0)) {
    return { kind: "stop" as const, outcome: stale(work, member, parent) };
  }
  const needsTrain =
    input.needsTrain ||
    isBehind ||
    (trainMode && snapshot.main.state === "pending");
  const combined =
    !needsTrain && stack.number !== null && member.pr === top.pr
      ? stackReceiptName(baseSha, stack.members)
      : null;
  const outcome = verifyMember(snapshot, member, {
    baseSha,
    combined,
    recovery: canRecover(work, member, baseSha),
    trainAdmission: needsTrain,
  });
  const ci = elapsed(snapshot, top.pr, top.headSha);
  if (outcome !== null) {
    return {
      kind: "stop" as const,
      outcome:
        outcome.kind === "pending" || outcome.kind === "needs-action"
          ? { ...outcome, ci }
          : outcome,
    };
  }
  return {
    kind: "next" as const,
    needsTrain,
    pipelineUrl: snapshot.pipelineUrl ?? undefined,
    ci,
  };
}

async function verifyStackMembers(
  work: MergeWork,
  io: Verification,
  stack: NonNullable<Awaited<ReturnType<typeof membership>>>,
  baseSha: string,
): Promise<
  | { kind: "stop"; outcome: MergeOutcome }
  | {
      kind: "ok";
      needsTrain: boolean;
      pipelineUrl: string | undefined;
      ci: ReturnType<typeof elapsed>;
    }
> {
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
      work,
      io,
      member,
      top,
      parent,
      baseSha,
      index,
      stack,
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

/** Worker has no trusted checkout. Require each revision to already contain its parent.
 * GitHub's stack.base.sha can describe an older revision. Read main separately. */
export async function verifyCandidate(
  work: MergeWork,
  io: Verification,
): Promise<MergeOutcome> {
  const baseSha = await io.main();
  const stack = await membership(work, io);
  const top = stack?.members.at(-1);
  if (!stack || !top)
    return blocked(
      "Expected the submitted open head(s), order and protected trunk",
    );
  const checked = await verifyStackMembers(work, io, stack, baseSha);
  if (checked.kind === "stop") return checked.outcome;
  const { needsTrain, pipelineUrl, ci } = checked;
  if (needsTrain) {
    return {
      kind: "needs-train",
      baseSha,
      reason: `Queued for Merge Train assembly onto ${baseSha.slice(0, 10)}`,
      pipelineUrl,
      ci,
    };
  }
  const commit = SourceGitCommitSchema.parse(
    await io.read(commitPath(top.headSha)),
  );
  if (commit.sha !== top.headSha)
    return blocked("Mismatched top commit", top.pr);
  const prepared: MergePrepared = {
    baseSha,
    treeSha: commit.tree.sha,
    stackNumber: stack.number,
  };
  const mismatch = await revalidate(work, io, stack, baseSha);
  if (mismatch !== null) return mismatch;
  return { kind: "ready", prepared, pipelineUrl, ci };
}
