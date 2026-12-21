import type { MergeOutcome } from "@shepherdjerred/ops-model/merge.ts";
import type { MergeTrainMember } from "@shepherdjerred/ops-model/merge-train.ts";
import {
  nativeMergeResult,
  submitNativeMerge,
  type PutMerge,
} from "#lib/git-spice/merge-async.ts";
import {
  LandingPullSchema,
  pullPath,
  type GitHubRead,
} from "#lib/git-spice/merge-stack.ts";
import { readMemberMergedCommits } from "./train-reconcile.ts";

export type SingleEntryOutcome =
  | {
      kind: "landed";
      commits: string[];
      tipSha: string;
      githubRequestId: string | null;
    }
  | { kind: "needs_action"; reason: string; githubRequestId: string | null }
  | { kind: "unknown"; reason: string; githubRequestId: string | null };

export type StackLandIO = {
  read: GitHubRead;
  put: PutMerge;
  mergeCommit: (pr: number) => Promise<string | null>;
};

type MemberStepResult =
  | { kind: "merged"; sha: string; githubRequestId: string | null }
  | { kind: "needs_action"; reason: string; githubRequestId: string | null }
  | { kind: "unknown"; reason: string; githubRequestId: string | null };

const RETARGET_POLL_LIMIT = 5;
const RETARGET_POLL_MS = 1000;
const RETRY_LIMIT_AFTER_RETARGET = 4;
const RETRY_DELAY_MS = 1500;

export function isStackMergeDecline(reason: string): boolean {
  return /GitHub declined the merge request \(HTTP (?:400|422)\)/u.test(reason);
}

export async function awaitNativeMerge(
  top: MergeTrainMember["members"][number],
  requestId: string,
  read: GitHubRead,
  sleep: (ms: number) => Promise<void>,
): Promise<
  | { status: "merged"; sha: string }
  | { status: "failed"; message: string }
  | { status: "unknown" }
> {
  for (let poll = 0; poll < 25; poll += 1) {
    const receipt = await nativeMergeResult(top, requestId, read);
    if (receipt.status === "merged") {
      return { status: "merged", sha: receipt.details.sha };
    }
    if (receipt.status === "failed") {
      return { status: "failed", message: receipt.message };
    }
    if (receipt.status === "unknown") return { status: "unknown" };
    await sleep(2000);
  }
  return { status: "unknown" };
}

async function waitForRetarget(
  member: MergeTrainMember["members"][number],
  read: GitHubRead,
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  for (let poll = 0; poll < RETARGET_POLL_LIMIT; poll += 1) {
    const pull = LandingPullSchema.parse(await read(pullPath(member.pr)));
    if (pull.base.ref === "main" || pull.merged) return;
    await sleep(RETARGET_POLL_MS);
  }
}

async function settleSubmittedMember(
  member: MergeTrainMember["members"][number],
  submitted: MergeOutcome,
  read: GitHubRead,
  sleep: (ms: number) => Promise<void>,
): Promise<MemberStepResult> {
  if (submitted.kind === "needs-action") {
    return {
      kind: "needs_action",
      reason: submitted.reason,
      githubRequestId: null,
    };
  }
  if (submitted.kind === "merged") {
    const sha = submitted.commits.at(-1);
    return sha === undefined
      ? {
          kind: "unknown",
          reason: "Missing merged commit SHA",
          githubRequestId: null,
        }
      : { kind: "merged", sha, githubRequestId: null };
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
  const settled = await awaitNativeMerge(member, githubRequestId, read, sleep);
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
  return { kind: "merged", sha: settled.sha, githubRequestId };
}

async function submitBottomUpMember(
  member: MergeTrainMember["members"][number],
  index: number,
  io: StackLandIO,
  sleep: (ms: number) => Promise<void>,
): Promise<MemberStepResult> {
  if (index > 0) {
    await waitForRetarget(member, io.read, sleep);
  }
  const attempts = index > 0 ? RETRY_LIMIT_AFTER_RETARGET : 1;
  let last: MemberStepResult = {
    kind: "unknown",
    reason: "Missing bottom-up merge attempt",
    githubRequestId: null,
  };
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const submitted = await submitNativeMerge(member, io.put, (sha) =>
      Promise.resolve({ kind: "merged", commits: [sha] }),
    );
    const shouldRetry =
      index > 0 &&
      attempt + 1 < attempts &&
      submitted.kind === "needs-action" &&
      isStackMergeDecline(submitted.reason);
    if (shouldRetry) {
      await sleep(RETRY_DELAY_MS);
      continue;
    }
    last = await settleSubmittedMember(member, submitted, io.read, sleep);
    return last;
  }
  return last;
}

/** Fallback for multi-PR stacks when GitHub rejects top-PR merge-async with
 * HTTP 400/422 (guaranteeing zero writes occurred on GitHub). Lands members
 * strictly bottom-up and verifies the resulting parent chain and final tree. */
export async function landStackBottomUp(
  entry: MergeTrainMember,
  parentSha: string,
  io: StackLandIO,
  sleep: (ms: number) => Promise<void>,
): Promise<SingleEntryOutcome> {
  let lastSha: string | null = null;
  let lastRequestId: string | null = null;
  for (const [index, member] of entry.members.entries()) {
    const step = await submitBottomUpMember(member, index, io, sleep);
    if (step.kind !== "merged") {
      if (index > 0) {
        return {
          kind: "unknown",
          reason: `Partial stack landing after PR #${String(entry.members[index - 1]?.pr)}: ${step.reason}`,
          githubRequestId: step.githubRequestId ?? lastRequestId,
        };
      }
      return step;
    }
    lastSha = step.sha;
    lastRequestId = step.githubRequestId;
  }
  const readback = await readMemberMergedCommits(entry, parentSha, io);
  if (readback === null || readback.tipSha !== lastSha) {
    return {
      kind: "unknown",
      reason: "Merged commit chain did not match verified Merge Train tree",
      githubRequestId: lastRequestId,
    };
  }
  return {
    kind: "landed",
    commits: readback.commits,
    tipSha: readback.tipSha,
    githubRequestId: lastRequestId,
  };
}
