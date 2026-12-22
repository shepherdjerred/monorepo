import { createHash } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import {
  MergeShaSchema,
  MergeStatusSchema,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import type {
  MergeTrainOutcome,
  MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";
import { z } from "zod";
import {
  MergeWorkerCredentialsSchema,
  type MergeWorkerCredentials,
} from "./merge-shared.ts";

const REPOSITORY = "shepherdjerred/monorepo";
const MAX_TRACKED_HEAD_SHAS = 500;
const REFRESH_POLL_DELAYS_MS = [0, 500, 1000] as const;

export const AUTO_REBASE_BOT_LOGINS: ReadonlySet<string> = new Set([
  "long-summer-intern[bot]",
  "app/long-summer-intern",
  "renovate[bot]",
  "app/renovate",
]);

const DENY_REASON_PATTERNS: readonly RegExp[] = [
  /\bmerge conflict\b|\bconflicted\b|\bconflicts\b|\bnot mergeable\b|\bdirty\b/iu,
  /\bci\/[a-z0-9-]+\b|\bmerge train ci\b|\bpipeline\b|\brequired status check\b|\bchecks? failed\b|\bcode[- ]review\b|\bchanges requested\b|\breview required\b|\bpolicy\b|\bunauthorized\b|\bincident authorization\b|\bnot open\b/iu,
];

const ELIGIBLE_REASON_PATTERNS: readonly RegExp[] = [
  /\bneeds parent [a-f0-9]{40}\b/iu,
  /\bstale[- ]base\b|\bout[- ]of[- ]date\b|\bbranch is behind\b/iu,
  /\bbase branch was modified\b|\btransient merge[- ]train eviction\b/iu,
  /\b(?:main|candidate) changed during verification\b/iu,
  /\bprepared base, tree or native stack changed\b/iu,
  /\bpull request head or diff parent changed\b/iu,
  /\bchanged state or head before merge train assembly\b/iu,
  /\bcould not stage pr #\d+ \(http 5\d\d\)/iu,
];

const BotPullSchema = z.object({
  number: z.int().positive(),
  state: z.string(),
  draft: z.boolean().default(false),
  merged: z.boolean().default(false),
  mergeable: z.boolean().nullable().optional(),
  mergeable_state: z.string().optional(),
  head: z.object({ sha: MergeShaSchema }),
  base: z.object({ ref: z.string() }),
  user: z.object({ login: z.string(), type: z.string() }),
});

const UpdateBranchBodySchema = z.object({ sha: MergeShaSchema.optional() });
const defaultAttemptedHeadShas = new Set<string>();

type HttpRequest = (url: string, init: RequestInit) => Promise<Response>;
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
  attemptedHeadShas?: Set<string>;
  sleep?: (ms: number) => Promise<void>;
};

export type BotRebaseOutcome =
  | { retried: true; headSha: string; status: MergeStatus }
  | { retried: false; reason: string };

export function isAllowlistedBotLogin(login: string): boolean {
  return AUTO_REBASE_BOT_LOGINS.has(login);
}

export function isAutoRebaseEligibleReason(reason: string): boolean {
  if (DENY_REASON_PATTERNS.some((pattern) => pattern.test(reason))) {
    return false;
  }
  return ELIGIBLE_REASON_PATTERNS.some((pattern) => pattern.test(reason));
}

export function deterministicBotRetryRequestId(
  batchId: string,
  pr: number,
  headSha: string,
): string {
  const bytes = createHash("sha256")
    .update(`bot-auto-rebase:${batchId}:${String(pr)}:${headSha}`)
    .digest();
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function hubBaseUrl(env: Readonly<Record<string, string | undefined>>): string {
  const host = env["OPS_HUB_URL"]?.trim();
  return host === undefined || host === ""
    ? "http://alert-dashboard-alert-dashboard-service.alert-dashboard:7341"
    : host;
}

function recordAttemptedHeadSha(set: Set<string>, key: string): void {
  if (set.size >= MAX_TRACKED_HEAD_SHAS) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(key);
}

function githubHeaders(token: string, json = false): Record<string, string> {
  return {
    Authorization: "Bearer " + token,
    "X-GitHub-Api-Version": "2026-03-10",
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

async function readPull(pr: number, io: GitHubIo) {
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

async function refreshHeadSha(
  pr: number,
  previousSha: string,
  io: GitHubIo,
): Promise<string> {
  let latest = previousSha;
  for (const delayMs of REFRESH_POLL_DELAYS_MS) {
    if (delayMs > 0) await io.sleep(delayMs);
    const pull = await readPull(pr, io);
    if (pull === null) continue;
    latest = pull.head.sha;
    if (latest !== previousSha) return latest;
  }
  return latest;
}

async function mintRebaseToken(
  env: MergeWorkerCredentials,
  signal: AbortSignal,
  deps: BotRebaseDeps,
): Promise<string> {
  const request = deps.request ?? fetch;
  const { token } = await (deps.mint ?? createGitHubAppInstallationToken)({
    env: {
      GITHUB_APP_ID: env.MERGE_GITHUB_APP_ID,
      GITHUB_APP_INSTALLATION_ID: env.MERGE_GITHUB_APP_INSTALLATION_ID,
      GITHUB_APP_PRIVATE_KEY: env.MERGE_GITHUB_APP_PRIVATE_KEY,
    },
    fetch: (url: string, init: RequestInit) =>
      request(url, { ...init, signal }),
    repositories: ["monorepo"],
    permissions: { contents: "write", pull_requests: "write" },
  });
  return token;
}

async function updatePullBranch(
  pr: number,
  expectedHeadSha: string,
  io: GitHubIo,
): Promise<
  | { ok: true; headSha: string }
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
  if (body.success && body.data.sha !== undefined) {
    return { ok: true, headSha: body.data.sha };
  }
  return { ok: true, headSha: await refreshHeadSha(pr, expectedHeadSha, io) };
}

type BatchCandidate = Pick<
  MergeStatus,
  "id" | "attempt" | "mode" | "members" | "incidentId" | "reason"
>;

function batchSkipReason(batch: BatchCandidate): string | null {
  if (
    batch.mode !== "single" ||
    batch.members.length !== 1 ||
    batch.incidentId !== undefined ||
    batch.attempt !== 1
  ) {
    return "not-eligible-batch";
  }
  if (batch.reason === null || !isAutoRebaseEligibleReason(batch.reason)) {
    return "ineligible-reason";
  }
  return null;
}

function pullSkipReason(
  pull: z.infer<typeof BotPullSchema> | null,
): string | null {
  if (
    pull?.state !== "open" ||
    pull.merged ||
    pull.draft ||
    pull.base.ref !== "main"
  ) {
    return "pull-not-open-on-main";
  }
  if (pull.user.type !== "Bot" || !isAllowlistedBotLogin(pull.user.login)) {
    return "non-bot-author";
  }
  if (pull.mergeable === false || pull.mergeable_state === "dirty") {
    return "merge-conflict";
  }
  return null;
}

export async function tryAutoRebaseEvictedBotBatch(
  batch: BatchCandidate,
  deps: BotRebaseDeps,
): Promise<BotRebaseOutcome> {
  const skip = batchSkipReason(batch);
  if (skip !== null) return { retried: false, reason: skip };
  const member = batch.members[0];
  if (member === undefined) return { retried: false, reason: "missing-member" };
  const attempted = deps.attemptedHeadShas ?? defaultAttemptedHeadShas;
  const attemptKey = `${String(member.pr)}:${member.headSha}`;
  if (attempted.has(attemptKey)) {
    return { retried: false, reason: "already-attempted" };
  }
  const configured = MergeWorkerCredentialsSchema.safeParse(deps.env);
  if (!configured.success) return { retried: false, reason: "unconfigured" };
  const env = configured.data;
  const request = deps.request ?? fetch;
  const signal = AbortSignal.any([deps.signal, AbortSignal.timeout(10_000)]);
  const io: GitHubIo = {
    token: await mintRebaseToken(env, signal, deps),
    signal,
    request,
    sleep: deps.sleep ?? ((ms: number) => pause(ms)),
  };
  const pull = await readPull(member.pr, io);
  const pullSkip = pullSkipReason(pull);
  if (pullSkip !== null || pull === null) {
    return { retried: false, reason: pullSkip ?? "pull-not-open-on-main" };
  }
  recordAttemptedHeadSha(attempted, attemptKey);
  const updated = await updatePullBranch(member.pr, pull.head.sha, io);
  if (!updated.ok) return { retried: false, reason: updated.reason };

  const retryUrl = new URL(
    "/api/merge/internal/v1/bot-retry",
    hubBaseUrl(deps.env),
  );
  const retryResponse = await request(retryUrl.href, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: "Bearer " + env.MERGE_WORKER_TOKEN,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      requestId: deterministicBotRetryRequestId(
        batch.id,
        member.pr,
        member.headSha,
      ),
      id: batch.id,
      pr: member.pr,
      previousHeadSha: member.headSha,
      headSha: updated.headSha,
    }),
    signal,
  });
  if (!retryResponse.ok) {
    return { retried: false, reason: "hub-retry-rejected" };
  }
  const status = MergeStatusSchema.parse(await retryResponse.json());
  return { retried: true, headSha: updated.headSha, status };
}

function collectEligibleTrainEvictions(
  train: MergeTrainStatus,
  outcome: MergeTrainOutcome,
): { batchId: string; reason: string }[] {
  if (train.incidentId !== undefined) return [];
  const raw: { batchId: string; reason: string }[] = [];
  if (outcome.kind === "assembled" || outcome.kind === "all-evicted") {
    for (const item of outcome.evicted) {
      if (item.requeue !== true && isAutoRebaseEligibleReason(item.reason)) {
        raw.push({ batchId: item.batchId, reason: item.reason });
      }
    }
  } else if (outcome.kind === "landed" || outcome.kind === "merged") {
    for (const item of outcome.memberResults) {
      if (
        item.status === "needs_action" &&
        item.reason !== undefined &&
        isAutoRebaseEligibleReason(item.reason)
      ) {
        raw.push({ batchId: item.batchId, reason: item.reason });
      }
    }
  }
  return raw.filter(({ batchId }) => {
    const member = train.members.find((entry) => entry.batchId === batchId);
    return member?.members.length === 1;
  });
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
