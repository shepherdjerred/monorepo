import type {
  MergeTrainDispatch,
  MergeTrainMember,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { z } from "zod";
import { REPOSITORY } from "#lib/ci/github.ts";
import {
  nativeMergeResult,
  submitNativeMerge,
  type PutMerge,
} from "#lib/git-spice/merge-async.ts";
import {
  checkNativeStack,
  LandingPullSchema,
  pullPath,
} from "#lib/git-spice/merge-stack.ts";

const MAX_RETRIES = 2;
const RETRY_WAIT_MS = 3000;
const STACK_READS = 3;
const STACK_WAIT_MS = 2000;
const REQUIRED_CHECKS = ["ci/code-review", "ci/merge-conflict"];
const combinedStatus = z.object({
  sha: z.string(),
  statuses: z.array(z.object({ context: z.string(), state: z.string() })),
});

export type EntryLandIO = {
  read: (path: string) => Promise<unknown>;
  main: () => Promise<string>;
  put: PutMerge;
  mergeCommit: (pr: number) => Promise<string | null>;
  /** Store one landing step in Hub. False means Hub did not store it. */
  record: (step: Omit<MergeTrainDispatch, "kind">) => Promise<boolean>;
  sleep: (ms: number) => Promise<void>;
  readMergedCommits: (
    entry: MergeTrainMember,
    parentSha: string,
  ) => Promise<{ commits: string[]; tipSha: string } | null>;
};

export type EntryOutcome =
  | {
      kind: "landed";
      commits: string[];
      tipSha: string;
      githubRequestId: string | null;
      reason?: string;
    }
  | { kind: "needs_action"; reason: string; githubRequestId: string | null }
  | { kind: "unknown"; reason: string; githubRequestId: string | null }
  | { kind: "not_sent"; reason: string };

type Attempt = {
  entry: MergeTrainMember;
  top: MergeTrainMember["members"][number];
  parentSha: string;
  /** PRs this train has already merged. */
  landed: readonly number[];
  bypassRules: boolean;
};

async function awaitNativeMerge(
  top: Attempt["top"],
  requestId: string,
  io: Pick<EntryLandIO, "read" | "sleep">,
): Promise<
  | { status: "merged"; sha: string }
  | { status: "failed"; message: string }
  | { status: "unknown" }
> {
  for (let poll = 0; poll < 25; poll += 1) {
    const receipt = await nativeMergeResult(top, requestId, io.read);
    if (receipt.status === "merged") {
      return { status: "merged", sha: receipt.details.sha };
    }
    if (receipt.status === "failed") {
      return { status: "failed", message: receipt.message };
    }
    if (receipt.status === "unknown") return { status: "unknown" };
    await io.sleep(2000);
  }
  return { status: "unknown" };
}

/** Ask GitHub to merge one entry once. Hub must hold a record of the attempt
 * before the request leaves, or a lost worker could not tell it from none. */
async function attemptEntry(
  { entry, top, parentSha, bypassRules }: Attempt,
  io: EntryLandIO,
): Promise<EntryOutcome> {
  const step = { batchId: entry.batchId };
  if (!(await io.record({ ...step, githubRequestId: null }))) {
    return {
      kind: "not_sent",
      reason:
        "Not sent to GitHub: Hub did not record the dispatch, or the landing had no time left.",
    };
  }
  const submitted = await submitNativeMerge(
    top,
    io.put,
    async () => {
      const readback = await io.readMergedCommits(entry, parentSha);
      return readback === null
        ? { kind: "unknown", reason: "Could not verify merged commit chain" }
        : { kind: "merged", commits: readback.commits };
    },
    { bypassRules },
  );
  if (submitted.kind === "needs-action") {
    return {
      kind: "needs_action",
      reason: submitted.reason,
      githubRequestId: null,
    };
  }
  if (submitted.kind === "merged") {
    const tip = submitted.commits.at(-1);
    if (tip === undefined) {
      return {
        kind: "unknown",
        reason: "Missing merged commit SHA",
        githubRequestId: null,
      };
    }
    return {
      kind: "landed",
      commits: submitted.commits,
      tipSha: tip,
      githubRequestId: null,
    };
  }
  if (submitted.kind !== "submitted") {
    return {
      kind: "unknown",
      reason:
        "reason" in submitted
          ? submitted.reason
          : "Uncertain GitHub dispatch during Merge Train landing",
      githubRequestId: null,
    };
  }
  const { githubRequestId } = submitted;
  // The request is already with GitHub, so a failed record must not stop the
  // wait: this landing still reports the ID in its own result.
  await io.record({ ...step, githubRequestId });
  const settled = await awaitNativeMerge(top, githubRequestId, io);
  if (settled.status === "failed") {
    return {
      kind: "needs_action",
      reason: `GitHub rejected Merge Train landing (${settled.message})`,
      githubRequestId,
    };
  }
  if (settled.status !== "merged") {
    return {
      kind: "unknown",
      reason: "Timed out waiting for GitHub merge-async completion",
      githubRequestId,
    };
  }
  const readback = await io.readMergedCommits(entry, parentSha);
  if (readback === null || readback.tipSha !== settled.sha) {
    return {
      kind: "unknown",
      reason: "Merged commit chain did not match verified Merge Train tree",
      githubRequestId,
    };
  }
  return {
    kind: "landed",
    commits: readback.commits,
    tipSha: readback.tipSha,
    githubRequestId,
  };
}

async function checkMember(
  member: Attempt["top"],
  io: EntryLandIO,
): Promise<{ baseRef: string } | { blocker: string }> {
  const pr = `#${String(member.pr)}`;
  const status = combinedStatus.parse(
    await io.read(
      `/repos/${REPOSITORY}/commits/${member.headSha}/status?per_page=100`,
    ),
  );
  const green = REQUIRED_CHECKS.every((name) =>
    status.statuses.some(
      (check) => check.context === name && check.state === "success",
    ),
  );
  if (!green || status.sha !== member.headSha) {
    return { blocker: `required checks are not green on PR ${pr}` };
  }
  const pull = LandingPullSchema.parse(await io.read(pullPath(member.pr)));
  if (
    pull.number !== member.pr ||
    pull.head.sha !== member.headSha ||
    pull.merged ||
    pull.state !== "open"
  ) {
    return { blocker: `PR ${pr} is no longer open at the submitted head` };
  }
  return { baseRef: pull.base.ref };
}

/** GitHub sometimes refuses a green PR with "required status checks are
 * expected". Retry only while every fact that made the PR landable still holds.
 * The top PR's native stack decides how the retry is sent. */
async function checkRetry(
  { entry, parentSha, landed }: Attempt,
  io: EntryLandIO,
): Promise<{ stack: number | null } | { blocker: string }> {
  await io.sleep(RETRY_WAIT_MS);
  try {
    for (const [index, member] of entry.members.entries()) {
      const checked = await checkMember(member, io);
      if ("blocker" in checked) return checked;
      if (index === 0 && checked.baseRef !== "main") {
        return { blocker: `PR #${String(member.pr)} no longer targets main` };
      }
    }
    const native = await checkNativeStack(entry.members, landed, io.read);
    if (native.kind === "unreadable") {
      return { blocker: "its GitHub stack could not be read" };
    }
    if (native.kind === "changed") return { blocker: native.reason };
    const { stack } = native;
    return (await io.main()) === parentSha
      ? { stack }
      : { blocker: "main moved" };
  } catch {
    return { blocker: "GitHub state could not be read" };
  }
}

type Refusal = Extract<EntryOutcome, { kind: "needs_action" }>;

const falseRefusal = /required status check/iu;

const bypassText = (sent: boolean) =>
  `bypass_rules ${sent ? "sent" : "not sent"}`;

function summary(tries: readonly string[], ending?: string): string {
  const numbered = tries.map(
    (text, index) => `Try ${String(index + 1)} ${text}`,
  );
  return [...numbered, ...(ending === undefined ? [] : [ending])]
    .join("; ")
    .slice(0, 2000);
}

/** A single PR that joined a GitHub native stack after it was queued is the
 * likely cause of the false refusals: GitHub's stack merges take no
 * `bypass_rules`, so a retry leaves it out for such a PR. */
async function retryEntry(
  attempt: Attempt,
  first: Refusal,
  io: EntryLandIO,
): Promise<EntryOutcome> {
  const tries = [`(${bypassText(attempt.bypassRules)}): ${first.reason}`];
  let refused = first;
  for (let retry = 0; retry < MAX_RETRIES; retry += 1) {
    const check = await checkRetry(attempt, io);
    if ("blocker" in check) {
      const ending = `not retried because ${check.blocker}`;
      return { ...refused, reason: summary(tries, ending) };
    }
    const bypassRules =
      attempt.entry.members.length === 1 && check.stack === null;
    const outcome = await attemptEntry({ ...attempt, bypassRules }, io);
    if (outcome.kind === "not_sent") {
      const ending = "the next try was not sent";
      return { ...refused, reason: summary(tries, ending) };
    }
    const stack =
      check.stack === null
        ? "no native stack"
        : `native stack ${String(check.stack)}`;
    const result = outcome.kind === "landed" ? "landed" : outcome.reason;
    tries.push(`(${bypassText(bypassRules)}, ${stack}): ${result}`);
    if (outcome.kind !== "needs_action" || !falseRefusal.test(outcome.reason)) {
      return { ...outcome, reason: summary(tries) };
    }
    refused = outcome;
  }
  return { ...refused, reason: summary(tries, "no tries left") };
}

/** Give GitHub a moment to answer, or to move the next PR onto main after the
 * one below it landed: stopping here sends the rest of the train back. */
async function settledStack(
  { members }: MergeTrainMember,
  landed: readonly number[],
  io: EntryLandIO,
) {
  let native = await checkNativeStack(members, landed, io.read);
  for (let reads = 1; reads < STACK_READS; reads += 1) {
    if (native.kind !== "unreadable") break;
    await io.sleep(STACK_WAIT_MS);
    native = await checkNativeStack(members, landed, io.read);
  }
  return native;
}

/** Land one entry, retrying only GitHub's false required-check refusals. The
 * stack is checked before Hub records a dispatch, so a refused entry never
 * looks sent. */
export async function landEntry(
  entry: MergeTrainMember,
  parentSha: string,
  io: EntryLandIO,
  landed: readonly number[],
): Promise<EntryOutcome> {
  const top = entry.members.at(-1);
  if (top === undefined) {
    return {
      kind: "needs_action",
      reason: "Batch has no PR members",
      githubRequestId: null,
    };
  }
  const native = await settledStack(entry, landed, io);
  if (native.kind === "unreadable") {
    return {
      kind: "not_sent",
      reason: `Not sent to GitHub: the GitHub stack of PR #${String(top.pr)} could not be read, or does not target main yet.`,
    };
  }
  if (native.kind === "changed") {
    return {
      kind: "needs_action",
      reason: `Not sent to GitHub: ${native.reason}; restack and resubmit.`,
      githubRequestId: null,
    };
  }
  const attempt = {
    entry,
    top,
    parentSha,
    landed,
    bypassRules: entry.members.length === 1,
  };
  const first = await attemptEntry(attempt, io);
  return first.kind === "needs_action" && falseRefusal.test(first.reason)
    ? retryEntry(attempt, first, io)
    : first;
}
