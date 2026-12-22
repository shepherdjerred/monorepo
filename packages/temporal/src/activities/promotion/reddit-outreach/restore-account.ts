import { Context } from "@temporalio/activity";
import { PromotionBrowser } from "#activities/promotion/browser.ts";
import { promotionTarget } from "#activities/promotion/manifest.ts";
import {
  promotionStore,
  type PromotionStore,
} from "#activities/promotion/store.ts";
import { resolvePromotionBrowserConnection } from "#activities/promotion/access/browser-connection.ts";
import {
  readRedditPromotionAccount,
  recordRedditAccountFailure,
  restoreRedditPromotionAccount,
} from "./ownership.ts";

export async function verifyRedditPromotionFeed(
  store: PromotionStore,
  signal: AbortSignal,
  options?: {
    beforeRedditNavigation?: () => Promise<void>;
    preserveHoldSince?: boolean;
    occurrenceId?: string;
  },
) {
  const conn = resolvePromotionBrowserConnection();
  const browser = new PromotionBrowser(
    promotionTarget("reddit-minecraftserver"),
    conn.baseUrl,
    conn.token,
    {
      protocol: conn.protocol,
      signal,
      captureChallenges: false,
      ...(options?.beforeRedditNavigation === undefined
        ? {}
        : { beforeRedditNavigation: options.beforeRedditNavigation }),
      redditAccount: {
        failure: async (failure) => {
          await recordRedditAccountFailure(store, {
            ...failure,
            preserveHoldSince: options?.preserveHoldSince,
            detail: {
              ...failure.detail,
              source: "reddit-account-restore",
              occurrenceId: options?.occurrenceId ?? null,
            },
          });
        },
        success: () => Promise.resolve(),
      },
    },
  );
  try {
    await browser.open("https://old.reddit.com/r/MinecraftServer/new/");
    await browser.readRedditFeedPage({
      subreddit: "MinecraftServer",
      limit: 1,
      account: "the_storm_mc",
    });
  } finally {
    await browser.close();
  }
}

/** An operator repairs the browser session before calling this read-only verification. */
export async function restoreRedditPromotionAccountActivity(input: {
  reason: string;
}) {
  const context = Context.current();
  const execution = context.info.workflowExecution;
  if (execution === undefined || context.info.namespace !== "prod")
    throw new Error(
      "Reddit account restoration requires a production Workflow",
    );
  const store = promotionStore();
  const owner = `${execution.workflowId}/${execution.runId}`;
  await restoreRedditPromotionAccount({
    store,
    owner,
    reason: input.reason,
    verify: ({ preserveHoldSince }) =>
      verifyRedditPromotionFeed(store, context.cancellationSignal, {
        preserveHoldSince,
        occurrenceId: owner,
      }),
  });
  return await readRedditPromotionAccount(store);
}
