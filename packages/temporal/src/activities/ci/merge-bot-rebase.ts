import { setTimeout as pause } from "node:timers/promises";
import {
  MergeShaSchema,
  MergeStatusSchema,
  type MergeBotRebaseCheckpoint,
  type MergeBotRebaseCheckpointRequest,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import type {
  MergeTrainOutcome,
  MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";
import { z } from "zod";
import { MergeWorkerCredentialsSchema } from "./merge-shared.ts";
import {
  BOT_REBASE_RECONCILE_TTL_MS,
  BotPullSchema,
  REPOSITORY,
  batchSkipReason,
  collectEligibleTrainEvictions,
  githubHeaders,
  hubBaseUrl,
  mintRebaseToken,
  postHubBotCheckpoint,
  postHubBotRetry,
  pullSkipReason,
  type BatchCandidate,
  type BotPull,
  type GitHubIo,
  type HttpRequest,
} from "./merge-bot-rebase-policy.ts";
import { classifyChangedHead } from "./merge-bot-rebase-head.ts";

const UNREADABLE_HEAD = "unreadable-head";
const REFRESH_POLL_DELAYS_MS = [0, 500, 1000] as const;
const UpdateBranchBodySchema = z.object({ sha: MergeShaSchema.optional() });

export type BotRebaseDeps = {
  env: Readonly<Record<string, string | undefined>>;
  signal: AbortSignal;
  request?: HttpRequest;
  mint?: typeof createGitHubAppInstallationToken;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

export type BotRebaseOutcome =
  | { retried: true; headSha: string; status: MergeStatus }
  | { retried: false; reason: string };

async function readPull(pr: number, io: GitHubIo): Promise<BotPull | null> {
  const response = await io.request(
    `https://api.github.com/repos/${REPOSITORY}/pulls/${String(pr)}`,
    {
      method: "GET",
      headers: githubHeaders(io.token),
      redirect: "error",
      signal: io.signal,
    },
  );
  if (!response.ok) return null;
  const parsed = BotPullSchema.safeParse(await response.json());
  return parsed.success ? parsed.data : null;
}

async function refreshUpdatedHeadSha(
  pr: number,
  previousSha: string,
  io: GitHubIo,
): Promise<string | null> {
  for (const delayMs of REFRESH_POLL_DELAYS_MS) {
    if (delayMs > 0) await io.sleep(delayMs);
    const pull = await readPull(pr, io);
    if (pull !== null && pull.head.sha !== previousSha) {
      return pull.head.sha;
    }
  }
  return null;
}

async function updatePullBranch(
  pr: number,
  expectedHeadSha: string,
  io: GitHubIo,
): Promise<
  | { ok: true; headSha: string | null }
  | { ok: false; reason: "merge-conflict" | "update-branch-failed" }
> {
  const response = await io.request(
    `https://api.github.com/repos/${REPOSITORY}/pulls/${String(pr)}/update-branch`,
    {
      method: "PUT",
      headers: githubHeaders(io.token, true),
      body: JSON.stringify({ expected_head_sha: expectedHeadSha }),
      redirect: "error",
      signal: io.signal,
    },
  );
  if (response.status === 422) return { ok: false, reason: "merge-conflict" };
  if (!response.ok) return { ok: false, reason: "update-branch-failed" };
  const body = UpdateBranchBodySchema.safeParse(
    await response.json().catch(() => ({})),
  );
  if (
    body.success &&
    body.data.sha !== undefined &&
    body.data.sha !== expectedHeadSha
  ) {
    return { ok: true, headSha: body.data.sha };
  }
  return {
    ok: true,
    headSha: await refreshUpdatedHeadSha(pr, expectedHeadSha, io),
  };
}

type HubContext = {
  env: Readonly<Record<string, string | undefined>>;
  token: string;
  signal: AbortSignal;
  request: HttpRequest;
  now: () => number;
};

type RebaseTarget = Omit<
  MergeBotRebaseCheckpointRequest,
  "requestId" | "action"
>;

/** Requeue a changed head only when it is the merge App's own update. */
async function settleChangedHead(
  target: RebaseTarget,
  headSha: string,
  io: GitHubIo,
  hub: HubContext,
): Promise<BotRebaseOutcome> {
  const { id, pr, previousHeadSha } = target;
  const head = await classifyChangedHead(headSha, previousHeadSha, io);
  if (head === "unreadable") return { retried: false, reason: UNREADABLE_HEAD };
  if (head === "unexpected") {
    const settled = await postHubBotCheckpoint(
      { ...target, action: "unexpected-head" },
      hub,
    );
    return {
      retried: false,
      reason: settled === null ? "checkpoint-rejected" : "unexpected-head",
    };
  }
  const status = await postHubBotRetry(
    { id, pr, previousHeadSha, headSha },
    hub,
  );
  return status === null
    ? { retried: false, reason: "hub-retry-rejected" }
    : { retried: true, headSha, status };
}

async function reconcileSingleCheckpoint(input: {
  batchId: string;
  checkpoint: MergeBotRebaseCheckpoint;
  pull: BotPull | null;
  io: GitHubIo;
  hub: HubContext;
}): Promise<BotRebaseOutcome> {
  const { batchId, checkpoint, pull, io, hub } = input;
  const target: RebaseTarget = {
    id: batchId,
    pr: checkpoint.pr,
    previousHeadSha: checkpoint.previousHeadSha,
    expectedUpdateFromSha: checkpoint.expectedUpdateFromSha,
  };
  const skip = pullSkipReason(pull);
  if (skip !== null || pull === null) {
    await postHubBotCheckpoint({ ...target, action: "conflict" }, hub);
    return { retried: false, reason: skip ?? "pull-not-open-on-main" };
  }
  let waiting = "awaiting-updated-head";
  if (pull.head.sha !== checkpoint.previousHeadSha) {
    const outcome = await settleChangedHead(target, pull.head.sha, io, hub);
    if (
      outcome.retried ||
      (outcome.reason !== UNREADABLE_HEAD &&
        outcome.reason !== "checkpoint-rejected")
    ) {
      return outcome;
    }
    waiting = outcome.reason;
  }
  const elapsedMs = hub.now() - Date.parse(checkpoint.requestedAt);
  if (Number.isFinite(elapsedMs) && elapsedMs > BOT_REBASE_RECONCILE_TTL_MS) {
    await postHubBotCheckpoint({ ...target, action: "expired" }, hub);
    return { retried: false, reason: "update-branch-expired" };
  }
  return { retried: false, reason: waiting };
}

async function executeFreshBotRebase(input: {
  batchId: string;
  pr: number;
  previousHeadSha: string;
  pull: BotPull;
  io: GitHubIo;
  hub: HubContext;
}): Promise<BotRebaseOutcome> {
  const { batchId, pr, previousHeadSha, pull, io, hub } = input;
  const target: RebaseTarget = {
    id: batchId,
    pr,
    previousHeadSha,
    expectedUpdateFromSha: previousHeadSha,
  };
  // Never update a changed head, even when it is behind: that would merge
  // `main` on top of commits nobody queued.
  if (pull.head.sha !== previousHeadSha) {
    const outcome = await settleChangedHead(target, pull.head.sha, io, hub);
    if (!outcome.retried && outcome.reason === UNREADABLE_HEAD) {
      // The checkpoint makes the next claim re-read the head until it expires.
      await postHubBotCheckpoint({ ...target, action: "start" }, hub);
    }
    return outcome;
  }
  if (
    (await postHubBotCheckpoint({ ...target, action: "start" }, hub)) === null
  ) {
    return { retried: false, reason: "checkpoint-rejected" };
  }
  const updated = await updatePullBranch(pr, previousHeadSha, io);
  if (!updated.ok) {
    if (updated.reason === "merge-conflict") {
      await postHubBotCheckpoint({ ...target, action: "conflict" }, hub);
    }
    return { retried: false, reason: updated.reason };
  }
  if (updated.headSha === null) {
    return { retried: false, reason: "awaiting-updated-head" };
  }
  return settleChangedHead(target, updated.headSha, io, hub);
}

export async function tryAutoRebaseEvictedBotBatch(
  batch: BatchCandidate,
  deps: BotRebaseDeps,
): Promise<BotRebaseOutcome> {
  const skip = batchSkipReason(batch);
  if (skip !== null) return { retried: false, reason: skip };
  const member = batch.members[0];
  if (member === undefined) return { retried: false, reason: "missing-member" };
  const configured = MergeWorkerCredentialsSchema.safeParse(deps.env);
  if (!configured.success) return { retried: false, reason: "unconfigured" };
  const env = configured.data;
  const request = deps.request ?? fetch;
  const signal = AbortSignal.any([deps.signal, AbortSignal.timeout(10_000)]);
  const hub: HubContext = {
    env: deps.env,
    token: env.MERGE_WORKER_TOKEN,
    signal,
    request,
    now: deps.now ?? Date.now,
  };
  const io: GitHubIo = {
    token: await mintRebaseToken(
      env,
      signal,
      deps,
      batch.botRebasePending === undefined,
    ),
    signal,
    request,
    sleep: deps.sleep ?? ((ms: number) => pause(ms)),
  };
  const pull = await readPull(member.pr, io);
  if (batch.botRebasePending !== undefined) {
    return reconcileSingleCheckpoint({
      batchId: batch.id,
      checkpoint: batch.botRebasePending,
      pull,
      io,
      hub,
    });
  }
  const pullSkip = pullSkipReason(pull);
  if (pullSkip !== null || pull === null) {
    return { retried: false, reason: pullSkip ?? "pull-not-open-on-main" };
  }
  return executeFreshBotRebase({
    batchId: batch.id,
    pr: member.pr,
    previousHeadSha: member.headSha,
    pull,
    io,
    hub,
  });
}

export async function reconcilePendingBotRebases(
  batches: readonly MergeStatus[],
  deps: BotRebaseDeps,
): Promise<BotRebaseOutcome[]> {
  if (batches.length === 0) return [];
  const configured = MergeWorkerCredentialsSchema.safeParse(deps.env);
  if (!configured.success) return [];
  const env = configured.data;
  const request = deps.request ?? fetch;
  const signal = AbortSignal.any([deps.signal, AbortSignal.timeout(10_000)]);
  const io: GitHubIo = {
    token: await mintRebaseToken(env, signal, deps, false),
    signal,
    request,
    sleep: deps.sleep ?? ((ms: number) => pause(ms)),
  };
  const hub = {
    env: deps.env,
    token: env.MERGE_WORKER_TOKEN,
    signal,
    request,
    now: deps.now ?? Date.now,
  };
  const results: BotRebaseOutcome[] = [];
  for (const batch of batches) {
    if (
      batch.state !== "needs-action" ||
      batch.attempt !== 1 ||
      batch.botRebasePending === undefined
    ) {
      continue;
    }
    const pull = await readPull(batch.botRebasePending.pr, io);
    results.push(
      await reconcileSingleCheckpoint({
        batchId: batch.id,
        checkpoint: batch.botRebasePending,
        pull,
        io,
        hub,
      }),
    );
  }
  return results;
}

export async function maybeAutoRebaseEvictedTrainMembers(
  train: MergeTrainStatus,
  outcome: MergeTrainOutcome,
  deps: BotRebaseDeps,
): Promise<BotRebaseOutcome[]> {
  const candidates = collectEligibleTrainEvictions(train, outcome);
  if (candidates.length === 0) return [];
  const token = deps.env["MERGE_WORKER_TOKEN"]?.trim();
  if (token === undefined || token === "") return [];
  const request = deps.request ?? fetch;
  const signal = AbortSignal.any([deps.signal, AbortSignal.timeout(10_000)]);
  const outcomes: BotRebaseOutcome[] = [];
  for (const candidate of candidates) {
    const batchUrl = new URL(
      `/api/merge/internal/v1/batches/${candidate.batchId}`,
      hubBaseUrl(deps.env),
    );
    const batchResponse = await request(batchUrl.href, {
      method: "GET",
      redirect: "error",
      headers: { Authorization: "Bearer " + token },
      signal,
    });
    if (!batchResponse.ok) continue;
    const parsed = MergeStatusSchema.safeParse(await batchResponse.json());
    if (!parsed.success || parsed.data.state !== "needs-action") continue;
    outcomes.push(
      await tryAutoRebaseEvictedBotBatch(
        { ...parsed.data, reason: parsed.data.reason ?? candidate.reason },
        deps,
      ),
    );
  }
  return outcomes;
}
