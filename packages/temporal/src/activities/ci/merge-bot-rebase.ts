import { setTimeout as pause } from "node:timers/promises";
import {
  MergeShaSchema,
  MergeStatusSchema,
  type MergeBotRebaseCheckpoint,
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
  type HttpRequest,
} from "./merge-bot-rebase-policy.ts";

const REPOSITORY = "shepherdjerred/monorepo";
const REFRESH_POLL_DELAYS_MS = [0, 500, 1000] as const;
const UpdateBranchBodySchema = z.object({ sha: MergeShaSchema.optional() });

type GitHubIo = {
  token: string;
  signal: AbortSignal;
  request: HttpRequest;
  sleep: (ms: number) => Promise<void>;
};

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

async function reconcileSingleCheckpoint(
  batchId: string,
  checkpoint: MergeBotRebaseCheckpoint,
  pull: BotPull | null,
  hub: {
    env: Readonly<Record<string, string | undefined>>;
    token: string;
    signal: AbortSignal;
    request: HttpRequest;
    now: () => number;
  },
): Promise<BotRebaseOutcome> {
  const skip = pullSkipReason(pull);
  if (skip !== null || pull === null) {
    await postHubBotCheckpoint(
      {
        id: batchId,
        pr: checkpoint.pr,
        previousHeadSha: checkpoint.previousHeadSha,
        expectedUpdateFromSha: checkpoint.expectedUpdateFromSha,
        action: "conflict",
      },
      hub,
    );
    return { retried: false, reason: skip ?? "pull-not-open-on-main" };
  }
  if (
    pull.head.sha !== checkpoint.expectedUpdateFromSha &&
    pull.head.sha !== checkpoint.previousHeadSha
  ) {
    const status = await postHubBotRetry(
      {
        id: batchId,
        pr: checkpoint.pr,
        previousHeadSha: checkpoint.previousHeadSha,
        headSha: pull.head.sha,
      },
      hub,
    );
    return status === null
      ? { retried: false, reason: "hub-retry-rejected" }
      : { retried: true, headSha: pull.head.sha, status };
  }
  const elapsedMs = hub.now() - Date.parse(checkpoint.requestedAt);
  if (Number.isFinite(elapsedMs) && elapsedMs > BOT_REBASE_RECONCILE_TTL_MS) {
    await postHubBotCheckpoint(
      {
        id: batchId,
        pr: checkpoint.pr,
        previousHeadSha: checkpoint.previousHeadSha,
        expectedUpdateFromSha: checkpoint.expectedUpdateFromSha,
        action: "expired",
      },
      hub,
    );
    return { retried: false, reason: "update-branch-expired" };
  }
  return { retried: false, reason: "awaiting-updated-head" };
}

type HubContext = {
  env: Readonly<Record<string, string | undefined>>;
  token: string;
  signal: AbortSignal;
  request: HttpRequest;
  now: () => number;
};

async function submitBotRetryOutcome(
  input: { id: string; pr: number; previousHeadSha: string; headSha: string },
  hub: HubContext,
): Promise<BotRebaseOutcome> {
  const status = await postHubBotRetry(input, hub);
  return status === null
    ? { retried: false, reason: "hub-retry-rejected" }
    : { retried: true, headSha: input.headSha, status };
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
  if (pull.head.sha !== previousHeadSha && pull.mergeable_state !== "behind") {
    return submitBotRetryOutcome(
      { id: batchId, pr, previousHeadSha, headSha: pull.head.sha },
      hub,
    );
  }
  const checkpoint = {
    id: batchId,
    pr,
    previousHeadSha,
    expectedUpdateFromSha: pull.head.sha,
  };
  if (
    (await postHubBotCheckpoint({ ...checkpoint, action: "start" }, hub)) ===
    null
  ) {
    return { retried: false, reason: "checkpoint-rejected" };
  }
  const updated = await updatePullBranch(pr, pull.head.sha, io);
  if (!updated.ok) {
    if (updated.reason === "merge-conflict") {
      await postHubBotCheckpoint({ ...checkpoint, action: "conflict" }, hub);
    }
    return { retried: false, reason: updated.reason };
  }
  if (updated.headSha === null || updated.headSha === previousHeadSha) {
    return { retried: false, reason: "awaiting-updated-head" };
  }
  return submitBotRetryOutcome(
    { id: batchId, pr, previousHeadSha, headSha: updated.headSha },
    hub,
  );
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
    return reconcileSingleCheckpoint(
      batch.id,
      batch.botRebasePending,
      pull,
      hub,
    );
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
      await reconcileSingleCheckpoint(
        batch.id,
        batch.botRebasePending,
        pull,
        hub,
      ),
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
