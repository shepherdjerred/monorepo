import type { MergeTrainMember } from "@shepherdjerred/ops-model/merge-train.ts";
import { z } from "zod";
import {
  nativeMergeResult,
  readDeclineDetail,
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
  send?: (
    path: string,
    init: { method: "POST" | "PATCH" | "DELETE"; body?: string },
  ) => Promise<Response>;
  mergeCommit: (pr: number) => Promise<string | null>;
};

type MemberStepResult =
  | { kind: "merged"; sha: string; githubRequestId: string | null }
  | {
      kind: "needs_action";
      reason: string;
      githubRequestId: string | null;
      retryable?: boolean;
    }
  | { kind: "unknown"; reason: string; githubRequestId: string | null };

const DirectMergeSuccessSchema = z.object({
  sha: z.string().regex(/^[a-f0-9]{40}$/u),
  merged: z.literal(true),
});

const RETARGET_POLL_LIMIT = 6;
const RETARGET_PATCH_AT_POLL = 2;
const RETARGET_POLL_MS = 1000;
const RETRY_LIMIT_AFTER_RETARGET = 4;
const RETRY_DELAY_MS = 2000;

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

async function ensureMainBase(
  member: MergeTrainMember["members"][number],
  index: number,
  io: StackLandIO,
  sleep: (ms: number) => Promise<void>,
): Promise<"ready" | "already_merged" | "not_main"> {
  const limit = index === 0 ? 1 : RETARGET_POLL_LIMIT;
  let patched = false;
  for (let poll = 0; poll < limit; poll += 1) {
    const pull = LandingPullSchema.parse(await io.read(pullPath(member.pr)));
    if (pull.merged) return "already_merged";
    if (pull.base.ref === "main") return "ready";
    if (
      !patched &&
      index > 0 &&
      poll + 1 >= RETARGET_PATCH_AT_POLL &&
      io.send !== undefined
    ) {
      patched = true;
      await io
        .send(pullPath(member.pr), {
          method: "PATCH",
          body: JSON.stringify({ base: "main" }),
        })
        .catch(() => null);
    }
    if (poll + 1 < limit) {
      await sleep(RETARGET_POLL_MS);
    }
  }
  return "not_main";
}

/** Standard REST PR squash-merge (`PUT /pulls/{pr}/merge`). Unlike GitHub's
 * preview `merge-async` endpoint — which rejects top stacked PRs with HTTP 400
 * and rejects bottom PRs of registered stacks with synthetic missing-status
 * errors (`AI-2018`) — standard REST `/merge` evaluates `main` rulesets directly
 * against `member.headSha` while applying the Merge App's `pull_request` bypass
 * on `merge-writer`. */
async function submitDirectPullMerge(
  member: MergeTrainMember["members"][number],
  put: PutMerge,
): Promise<MemberStepResult> {
  try {
    const response = await put(
      `${pullPath(member.pr)}/merge`,
      JSON.stringify({
        sha: member.headSha,
        merge_method: "squash",
      }),
    );
    if (response.status === 200) {
      const parsed = DirectMergeSuccessSchema.safeParse(await response.json());
      if (!parsed.success) {
        return {
          kind: "unknown",
          reason: `Malformed GitHub merge response for PR #${String(member.pr)}`,
          githubRequestId: null,
        };
      }
      return { kind: "merged", sha: parsed.data.sha, githubRequestId: null };
    }
    if ([400, 403, 404, 405, 409, 422].includes(response.status)) {
      const detail = await readDeclineDetail(response);
      return {
        kind: "needs_action",
        reason: `GitHub declined PR #${String(member.pr)} squash merge (HTTP ${String(response.status)})${detail === null ? "" : `: ${detail}`}`,
        githubRequestId: null,
        retryable: [405, 409, 422].includes(response.status),
      };
    }
    return {
      kind: "unknown",
      reason: `Unexpected GitHub merge status HTTP ${String(response.status)} for PR #${String(member.pr)}`,
      githubRequestId: null,
    };
  } catch {
    return {
      kind: "unknown",
      reason: `Unconfirmed GitHub merge dispatch for PR #${String(member.pr)}. Reconciling read-only.`,
      githubRequestId: null,
    };
  }
}

async function submitBottomUpMember(
  member: MergeTrainMember["members"][number],
  index: number,
  io: StackLandIO,
  sleep: (ms: number) => Promise<void>,
): Promise<MemberStepResult> {
  const baseState = await ensureMainBase(member, index, io, sleep);
  if (baseState === "already_merged") {
    const sha = await io.mergeCommit(member.pr);
    return sha === null
      ? {
          kind: "unknown",
          reason: `PR #${String(member.pr)} is merged without a recorded merge commit SHA`,
          githubRequestId: null,
        }
      : { kind: "merged", sha, githubRequestId: null };
  }
  if (baseState === "not_main") {
    return {
      kind: "needs_action",
      reason: `PR #${String(member.pr)} base branch did not retarget to main before merge`,
      githubRequestId: null,
    };
  }
  const attempts = index > 0 ? RETRY_LIMIT_AFTER_RETARGET : 1;
  let last: MemberStepResult = {
    kind: "unknown",
    reason: "Missing bottom-up merge attempt",
    githubRequestId: null,
  };
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    last = await submitDirectPullMerge(member, io.put);
    if (
      index > 0 &&
      attempt + 1 < attempts &&
      last.kind === "needs_action" &&
      last.retryable === true
    ) {
      await sleep(RETRY_DELAY_MS);
      continue;
    }
    return last;
  }
  return last;
}

/** Bottom-up stack lander for multi-PR stacks (`AI-2018`). Merges each member
 * sequentially into `main` via standard REST `PUT /pulls/{pr}/merge` after
 * confirming `base.ref === "main"`, then verifies the resulting linear parent
 * chain and final tree SHA against the Woodpecker-verified Merge Train tree. */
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
