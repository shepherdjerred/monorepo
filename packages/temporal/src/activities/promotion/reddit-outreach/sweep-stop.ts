import { S3ServiceException } from "@aws-sdk/client-s3";
import type { RedditOutreachFailureCategory } from "@shepherdjerred/ops-model/promotion/reddit-outreach.ts";
import { z } from "zod/v4";
import { providerBudgetFailure } from "#lib/agent-runner/provider-budget.ts";
import { recordAiProviderBudgetDeferred } from "#observability/metrics-ai-budget.ts";
import { PromotionUrlScopeError } from "#shared/promotion/model.ts";
import { PromotionSnapshotBlocked } from "#activities/promotion/access/browser-snapshot.ts";
import { RedditBrowserReadError } from "#activities/promotion/reddit-discovery/browser-reader.ts";
import {
  DecisionHttpError,
  DecisionRateLimit,
} from "#activities/promotion/reddit-discovery/decisions.ts";
import type { PromotionStore } from "#activities/promotion/store.ts";
import { RedditNavigationBudget } from "./browser-session.ts";
import { RedditDatasetStorageError } from "./dataset.ts";
import {
  readRedditPromotionAccount,
  RedditAccountBusy,
  RedditAccountUnavailable,
} from "./ownership.ts";
import type { SweepSummary } from "./sweep-audit.ts";

const BackoffSchema = z.iso.datetime();
const DECISIONS_BACKOFF_KEY = "reddit-outreach/decisions-defer-until.json";
const DECISIONS_RATE_LIMIT_MS = 30 * 60_000;
const DECISIONS_QUOTA_MS = 6 * 60 * 60_000;

export function readRedditDecisionsBackoff(store: PromotionStore) {
  return store.read(DECISIONS_BACKOFF_KEY, BackoffSchema);
}

export function redditThreadReadBlockedReason(error: unknown) {
  if (error instanceof PromotionSnapshotBlocked)
    return `PinchTab content scanner blocked ${error.selector ?? "the thread"}`;
  if (error instanceof PromotionUrlScopeError)
    return "Reddit thread was outside its allowed URL scope";
  return null;
}

async function recordDecisionsBackoff(
  store: PromotionStore,
  {
    retryAt,
    quotaExhausted,
  }: { retryAt: string | null; quotaExhausted: boolean },
) {
  const now = Date.now();
  const requested = retryAt === null ? 0 : Date.parse(retryAt);
  // Quota exhaustion requires a budget change or rollover. Probe only on a
  // later sweep, even if the provider supplied a short rate-limit deadline.
  const deadline = quotaExhausted
    ? Math.max(now + DECISIONS_QUOTA_MS, requested)
    : requested > now
      ? requested
      : now + DECISIONS_RATE_LIMIT_MS;
  const until = new Date(deadline).toISOString();
  for (let attempt = 0; attempt < 5; attempt++) {
    const prior = await readRedditDecisionsBackoff(store);
    if (prior !== undefined && Date.parse(prior.value) >= deadline)
      return prior.value;
    if (await store.put(DECISIONS_BACKOFF_KEY, until, prior?.etag))
      return until;
  }
  throw new Error("Concurrent Reddit Decisions backoff update did not settle");
}

function failureCategory(error: unknown): RedditOutreachFailureCategory {
  if (error instanceof DecisionHttpError) return "decisions";
  if (
    error instanceof RedditBrowserReadError ||
    redditThreadReadBlockedReason(error) !== null
  )
    return "browser";
  return error instanceof S3ServiceException ||
    error instanceof RedditDatasetStorageError
    ? "storage"
    : "other";
}

/** A listing failure that skips one community instead of ending the sweep. */
export function redditListingFailure(error: unknown): Error | undefined {
  if (error instanceof PromotionUrlScopeError)
    return new Error("Reddit listing was outside its allowed URL scope");
  return error instanceof RedditBrowserReadError && error.kind === "page"
    ? error
    : undefined;
}

export function recordSweepFailure(
  summary: SweepSummary,
  subreddit: string,
  error: unknown,
  category = failureCategory(error),
) {
  summary.failureCategory = category;
  summary.failures.push({
    subreddit,
    reason:
      error instanceof Error
        ? error.message
        : "Unexpected Reddit outreach failure",
  });
}

export async function recordSweepStop(
  store: PromotionStore,
  summary: SweepSummary,
  signal: AbortSignal,
  error: unknown,
) {
  if (signal.aborted) {
    summary.stopReason = "deadline";
    return;
  }
  if (error instanceof RedditNavigationBudget) {
    summary.stopReason = "browser-budget";
    return;
  }
  if (error instanceof RedditAccountUnavailable) {
    summary.stopReason = error.kind;
    summary.deferUntil = error.retryAt;
    return;
  }
  if (
    error instanceof RedditBrowserReadError &&
    ["identity", "challenge", "rate-limit"].includes(error.kind)
  ) {
    const account = await readRedditPromotionAccount(store);
    summary.stopReason = account.hold ?? error.kind;
    summary.deferUntil = account.retryAt;
    recordSweepFailure(summary, "reddit account", error);
    return;
  }
  if (error instanceof RedditAccountBusy) {
    summary.stopReason = "account-busy";
    return;
  }
  const budget = providerBudgetFailure(error);
  if (budget !== undefined) {
    recordAiProviderBudgetDeferred("reddit-outreach", budget.code);
    summary.stopReason = "provider-budget";
    summary.deferUntil = await recordDecisionsBackoff(store, {
      retryAt: budget.retryAt,
      quotaExhausted: true,
    });
    recordSweepFailure(summary, "sweep", budget, "decisions");
    return;
  }
  if (error instanceof DecisionHttpError && error.status === 429) {
    summary.stopReason = "decisions-rate-limit";
    summary.deferUntil = await recordDecisionsBackoff(store, {
      retryAt: error.retryAt,
      quotaExhausted:
        error instanceof DecisionRateLimit && error.quotaExhausted,
    });
  } else {
    summary.stopReason = "blocked";
  }
  recordSweepFailure(summary, "sweep", error);
}
