import { promotionManifest } from "#activities/promotion/manifest.ts";
import { promotionSpendDay } from "#activities/promotion/control/budget.ts";
import {
  readRedditPromotionAccount,
  recoverClosedRedditOwner,
} from "#activities/promotion/reddit-outreach/ownership.ts";
import {
  isRedditPost,
  REDDIT_POSTS_PER_DAY,
} from "#shared/promotion/cadence.ts";
import {
  assertPromotionOwnership,
  readPromotionState,
  updatePromotionState,
  type PromotionStore,
} from "#activities/promotion/store.ts";
import { promotionBrowserConnection } from "#activities/promotion/transport.ts";
import type {
  PromotionState,
  PromotionTarget,
} from "#shared/promotion/model.ts";
import { savePromotionEvidence } from "./evidence.ts";
import { promotionObservationText } from "./observation.ts";
import {
  capturePublicRedditReceipt,
  publicRedditRemoval,
} from "./public-receipt.ts";

type RedditPostCheck = {
  target: PromotionTarget;
  state: PromotionState;
  store: PromotionStore;
  occurrenceId: string;
  signal: AbortSignal;
};

/** Recheck the last exact receipt before replacing a public standalone post. */
export async function assertPreviousRedditPostVisible(input: RedditPostCheck) {
  if (
    !(await redditPostStillVisible(input, (current) => {
      assertPromotionOwnership(current, input.occurrenceId);
    }))
  )
    throw new Error(
      "Previous Reddit post was later filtered; this community rests before the next post",
    );
}

/** Records a later removal. A post without a checkable receipt counts as visible. */
export async function redditPostStillVisible(
  input: RedditPostCheck,
  assertWritable?: (current: PromotionState) => void,
): Promise<boolean> {
  const { target, state, store, occurrenceId, signal } = input;
  if (!isRedditPost(target)) return true;
  const prior = state.attempts.findLast(
    (attempt) => !["no-action", "unconfirmed"].includes(attempt.status),
  );
  if (prior?.status !== "verified" || prior.receiptUrl === null) return true;
  const expectedQuote = prior.contentExcerpt?.split("\n")[0]?.trim();
  if (expectedQuote === undefined || expectedQuote === "") return true;
  const page = await capturePublicRedditReceipt({
    target,
    url: prior.receiptUrl,
    ...promotionBrowserConnection(),
    signal,
    saveEvidence: (bytes) =>
      savePromotionEvidence(target.id, occurrenceId, bytes, false),
    expectedQuote,
  });
  if (!publicRedditRemoval(promotionObservationText(page.text))) return true;
  await updatePromotionState(store, target.id, (current) => {
    assertWritable?.(current);
    return {
      ...current,
      attempts: current.attempts.map((attempt) =>
        attempt.occurrenceId === prior.occurrenceId &&
        attempt.status === "verified"
          ? {
              ...attempt,
              status: "filtered",
              moderation: {
                observedAt: new Date().toISOString(),
                evidenceKey: page.screenshotKey,
              },
            }
          : attempt,
      ),
    };
  });
  return false;
}

type RedditRun = {
  target: PromotionTarget;
  store: PromotionStore;
  occurrenceId: string;
  signal: AbortSignal;
};

/** Says why this Reddit run has to wait, or null when it may start. */
export async function redditAccountDeferral(
  input: RedditRun & { scheduled: boolean },
): Promise<string | null> {
  const { store, target } = input;
  // A retry must not overwrite the prior owner's settlement evidence when
  // Temporal is unavailable or the previous writer still owns the account.
  await recoverClosedRedditOwner(store, input.signal);
  const account = await readRedditPromotionAccount(store);
  if (account.owner !== null)
    return "The Reddit promotion account is already owned";
  if (!input.scheduled || !isRedditPost(target)) return null;
  if ((await redditPostsToday(store)) >= REDDIT_POSTS_PER_DAY)
    return `Reddit already got ${String(REDDIT_POSTS_PER_DAY)} posts today`;
  const posted = await visibleRedditPostToday(input);
  return posted === null
    ? null
    : `Today's Reddit post is already up: ${posted}`;
}

/** Counts every post sent today, including removed and unconfirmed ones. */
export async function redditPostsToday(store: PromotionStore): Promise<number> {
  const today = promotionSpendDay(new Date());
  const states = await Promise.all(
    promotionManifest.targets
      .filter((target) => isRedditPost(target))
      .map((target) => readPromotionState(store, target.id)),
  );
  return states
    .flatMap((state) => state.attempts)
    .filter(
      (attempt) =>
        attempt.status !== "no-action" &&
        promotionSpendDay(new Date(attempt.attemptedAt)) === today,
    ).length;
}

/** Names today's Reddit post in another community when the public can see it. */
export async function visibleRedditPostToday(
  input: RedditRun,
): Promise<string | null> {
  const today = promotionSpendDay(new Date());
  for (const target of promotionManifest.targets) {
    if (!isRedditPost(target) || target.id === input.target.id) continue;
    const state = await readPromotionState(input.store, target.id);
    const latest = state.attempts.findLast(
      (attempt) => attempt.status !== "no-action",
    );
    if (
      latest?.status === "verified" &&
      promotionSpendDay(new Date(latest.attemptedAt)) === today &&
      (await redditPostStillVisible({ ...input, target, state }))
    )
      return target.id;
  }
  return null;
}
