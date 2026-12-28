import { createHash } from "node:crypto";
import {
  MergeShaSchema,
  MergeStatusSchema,
  type MergeBotRebaseCheckpointRequest,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import type {
  MergeTrainOutcome,
  MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";
import { z } from "zod";
import {
  mergeAppTokenRequest,
  type MergeWorkerCredentials,
} from "./merge-shared.ts";

export const REPOSITORY = "shepherdjerred/monorepo";
export const BOT_REBASE_RECONCILE_TTL_MS = 5 * 60_000;

const AUTO_REBASE_BOT_LOGINS: ReadonlySet<string> = new Set([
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

export const BotPullSchema = z.object({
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
export type BotPull = z.infer<typeof BotPullSchema>;

export type HttpRequest = (url: string, init: RequestInit) => Promise<Response>;

export type GitHubIo = {
  token: string;
  signal: AbortSignal;
  request: HttpRequest;
  sleep: (ms: number) => Promise<void>;
};

export type BatchCandidate = Pick<
  MergeStatus,
  | "id"
  | "attempt"
  | "mode"
  | "members"
  | "incidentId"
  | "reason"
  | "botRebasePending"
>;

export function isAllowlistedBotLogin(login: string): boolean {
  return AUTO_REBASE_BOT_LOGINS.has(login);
}

export function isAutoRebaseEligibleReason(reason: string): boolean {
  if (DENY_REASON_PATTERNS.some((pattern) => pattern.test(reason))) {
    return false;
  }
  return ELIGIBLE_REASON_PATTERNS.some((pattern) => pattern.test(reason));
}

export function deterministicBotRebaseUuid(seed: string): string {
  const bytes = createHash("sha256").update(seed).digest();
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function deterministicBotRetryRequestId(
  batchId: string,
  pr: number,
  headSha: string,
): string {
  return deterministicBotRebaseUuid(
    `bot-auto-rebase:${batchId}:${String(pr)}:${headSha}`,
  );
}

export function hubBaseUrl(
  env: Readonly<Record<string, string | undefined>>,
): string {
  const host = env["OPS_HUB_URL"]?.trim();
  return host === undefined || host === ""
    ? "http://alert-dashboard-alert-dashboard-service.alert-dashboard:7341"
    : host;
}

export function batchSkipReason(batch: BatchCandidate): string | null {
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

export function pullSkipReason(pull: BotPull | null): string | null {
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

export async function postHubBotCheckpoint(
  input: Omit<MergeBotRebaseCheckpointRequest, "requestId">,
  hub: {
    env: Readonly<Record<string, string | undefined>>;
    token: string;
    signal: AbortSignal;
    request: HttpRequest;
  },
): Promise<MergeStatus | null> {
  const url = new URL(
    "/api/merge/internal/v1/bot-rebase-checkpoint",
    hubBaseUrl(hub.env),
  );
  const requestId = deterministicBotRebaseUuid(
    `bot-rebase-checkpoint:${input.action}:${input.id}:${String(input.pr)}:${input.previousHeadSha}:${input.expectedUpdateFromSha}`,
  );
  const response = await hub.request(url.href, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: "Bearer " + hub.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ...input, requestId }),
    signal: hub.signal,
  });
  if (!response.ok) return null;
  const parsed = MergeStatusSchema.safeParse(await response.json());
  return parsed.success ? parsed.data : null;
}

export async function postHubBotRetry(
  input: { id: string; pr: number; previousHeadSha: string; headSha: string },
  hub: {
    env: Readonly<Record<string, string | undefined>>;
    token: string;
    signal: AbortSignal;
    request: HttpRequest;
  },
): Promise<MergeStatus | null> {
  const url = new URL("/api/merge/internal/v1/bot-retry", hubBaseUrl(hub.env));
  const response = await hub.request(url.href, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: "Bearer " + hub.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      requestId: deterministicBotRetryRequestId(
        input.id,
        input.pr,
        input.previousHeadSha,
      ),
      ...input,
    }),
    signal: hub.signal,
  });
  if (!response.ok) return null;
  return MergeStatusSchema.parse(await response.json());
}

export function githubHeaders(
  token: string,
  json = false,
): Record<string, string> {
  return {
    Authorization: "Bearer " + token,
    "X-GitHub-Api-Version": "2026-03-10",
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

export async function mintRebaseToken(
  env: MergeWorkerCredentials,
  signal: AbortSignal,
  deps: {
    request?: HttpRequest;
    mint?: typeof createGitHubAppInstallationToken;
  },
  write: boolean,
): Promise<string> {
  const request = deps.request ?? fetch;
  const { token } = await (deps.mint ?? createGitHubAppInstallationToken)({
    ...mergeAppTokenRequest(env, request, signal),
    permissions: write
      ? { contents: "write", pull_requests: "write" }
      : { contents: "read", pull_requests: "read" },
  });
  return token;
}

export function collectEligibleTrainEvictions(
  train: MergeTrainStatus,
  outcome: MergeTrainOutcome,
): { batchId: string; reason: string }[] {
  if (train.incidentId !== undefined) return [];
  const raw: { batchId: string; reason: string }[] = [];
  if (
    outcome.kind === "assembled" ||
    outcome.kind === "all-evicted" ||
    outcome.kind === "refill"
  ) {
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
