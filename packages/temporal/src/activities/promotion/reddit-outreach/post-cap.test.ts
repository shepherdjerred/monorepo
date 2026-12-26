import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { promotionTarget } from "#activities/promotion/manifest.ts";
import {
  redditAccountDeferral,
  redditPostsToday,
} from "#activities/promotion/publication/recheck-reddit.ts";
import {
  updatePromotionState,
  type PromotionStore,
} from "#activities/promotion/store.ts";
import { memoryPromotionStore } from "#activities/promotion/test-support.ts";
import { REDDIT_POSTS_PER_DAY } from "#shared/promotion/cadence.ts";
import type { PromotionState } from "#shared/promotion/model.ts";

type Status = PromotionState["attempts"][number]["status"];

async function addPost(
  store: PromotionStore,
  targetId: string,
  attemptedAt: string,
  status: Status,
) {
  await updatePromotionState(store, targetId, (state) => ({
    ...state,
    attempts: [
      ...state.attempts,
      {
        occurrenceId: `storm-promotion/${targetId}/${attemptedAt}`,
        attemptedAt,
        settledAt: attemptedAt,
        status,
        contentHash: "fixture",
        contentExcerpt: "The Storm [SMP]",
        receiptUrl: null,
        evidenceKey: null,
        beforeSubmission: [],
      },
    ],
  }));
}

beforeEach(() => {
  // 18:00 Pacific on December 25.
  vi.useFakeTimers({ now: Date.parse("2026-12-26T02:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

function defer(store: PromotionStore, scheduled: boolean) {
  return new MockActivityEnvironment().run(redditAccountDeferral, {
    target: promotionTarget("reddit-minecraftserver"),
    store,
    occurrenceId: "evening-run",
    signal: new AbortController().signal,
    scheduled,
  });
}

it("stops scheduled posts at the cap, counting removed and unconfirmed ones", async () => {
  const store = memoryPromotionStore();
  await addPost(store, "reddit-smp", "2026-12-26T00:10:00.000Z", "uncertain");
  await addPost(
    store,
    "reddit-mcservers",
    "2026-12-26T01:10:00.000Z",
    "filtered",
  );
  await expect(defer(store, true)).resolves.toBeNull();
  await addPost(
    store,
    "reddit-minecraftsmps",
    "2026-12-26T01:40:00.000Z",
    "filtered",
  );
  await expect(redditPostsToday(store)).resolves.toBe(REDDIT_POSTS_PER_DAY);
  await expect(defer(store, true)).resolves.toBe(
    "Reddit already got 3 posts today",
  );
  await expect(defer(store, false)).resolves.toBeNull();
});

it("ignores yesterday's posts, unsent runs and other sites", async () => {
  const store = memoryPromotionStore();
  // 23:30 Pacific on December 24.
  await addPost(store, "reddit-smp", "2026-12-25T07:30:00.000Z", "verified");
  await addPost(
    store,
    "reddit-mcservers",
    "2026-12-26T01:30:00.000Z",
    "no-action",
  );
  await addPost(store, "builtbybit", "2026-12-26T00:30:00.000Z", "verified");
  await expect(redditPostsToday(store)).resolves.toBe(0);
});
