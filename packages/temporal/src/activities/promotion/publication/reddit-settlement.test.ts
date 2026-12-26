import { expect, it, vi } from "vitest";
import { promotionTarget } from "#activities/promotion/manifest.ts";
import { memoryPromotionStore } from "#activities/promotion/test-support.ts";
import {
  readPromotionState,
  updatePromotionState,
} from "#activities/promotion/store.ts";
import { promotionExecutionOutcome } from "#activities/promotion/control/execution-health.ts";
import { redditFeedOmitsPost } from "./public-receipt.ts";
import { PromotionTaskJournal } from "./task.ts";
import type { PromotionTaskResult } from "./task-contract.ts";

const now = Date.parse("2026-12-26T00:06:35.000Z");
const publishedAt = "2026-12-26T00:06:48.000Z";
const title = "The Storm [SMP] {Java & Bedrock}";
const short = "https://www.reddit.com/r/smp/comments/1ytnaww/";
const permalink = `${short}the_storm_smp/`;
const heading = (text: string) => `- heading "${text}"`;

const claimed: PromotionTaskResult = {
  status: "verified",
  summary: "Posted once",
  performedAction: true,
  nextEligibleAt: null,
  preparedContent: "",
  evidence: [],
  receipt: null,
};
const wrongLabel: PromotionTaskResult["receipt"] = {
  status: "filtered",
  url: permalink,
  quote: "Another line on the page",
  occurrenceId: null,
};

async function harness(
  mode: "run" | "reconcile",
  page: { url?: string; removed: boolean },
) {
  const store = memoryPromotionStore();
  const target = promotionTarget("reddit-smp");
  await updatePromotionState(store, target.id, (state) => ({
    ...state,
    lock: { occurrenceId: "fixture", acquiredAt: new Date(now).toISOString() },
    attempts: [
      {
        occurrenceId: mode === "run" ? "fixture" : "earlier-run",
        attemptedAt: new Date(now).toISOString(),
        settledAt: null,
        status: "uncertain",
        receiptUrl: null,
        evidenceKey: null,
        contentHash: "hash",
        contentExcerpt: `${title}\nThe body.`,
        beforeSubmission: [],
      },
    ],
  }));
  const capture = vi.fn().mockResolvedValue({
    url: page.url ?? permalink,
    text: heading(title),
    screenshotKey: "public.png",
    publishedAt,
    removed: page.removed,
  });
  const journal = new PromotionTaskJournal({
    target,
    store,
    occurrenceId: "fixture",
    mode,
    enabled: () => Promise.resolve(true),
    now: () => now,
    capture,
  });
  return {
    capture,
    journal,
    attempt: async () => {
      const state = await readPromotionState(store, target.id);
      return state.attempts[0];
    },
  };
}

it.each([
  ["run", null, false, "verified"],
  ["run", wrongLabel, false, "verified"],
  ["run", null, true, "filtered"],
  ["reconcile", { ...wrongLabel, status: "verified" }, true, "filtered"],
  ["reconcile", null, false, "verified"],
] as const)(
  "settles a %s from the public page whatever the agent reported (case %#)",
  async (mode, receipt, removed, status) => {
    const test = await harness(mode, { removed });
    test.journal.observe({ url: short, text: heading(title) });
    const result = { ...claimed, receipt };
    await test.journal.finish(result);
    expect(test.capture).toHaveBeenCalledExactlyOnceWith({
      url: short,
      quote: title,
    });
    expect(await test.attempt()).toMatchObject({
      status,
      receiptUrl: permalink,
      evidenceKey: "public.png",
    });
    expect(promotionExecutionOutcome(result)).toBe(
      removed ? "skip" : "success",
    );
  },
);

it("keeps the attempt uncertain when the agent never reached the post", async () => {
  const test = await harness("run", { removed: false });
  test.journal.observe({
    url: "https://www.reddit.com/r/smp/new/",
    text: heading(title),
  });
  await expect(test.journal.finish({ ...claimed })).rejects.toThrow(
    "remote receipt",
  );
  expect(test.capture).not.toHaveBeenCalled();
  expect(await test.attempt()).toMatchObject({ status: "uncertain" });
});

it("does not settle from a different post", async () => {
  const test = await harness("run", {
    url: "https://www.reddit.com/r/smp/comments/other/the_storm_smp/",
    removed: false,
  });
  test.journal.observe({ url: short, text: heading(title) });
  await expect(test.journal.finish({ ...claimed })).rejects.toThrow(
    "different post",
  );
  expect(await test.attempt()).toMatchObject({ status: "uncertain" });
});

const older = { id: "1yt80ai", createdAt: "2026-12-25T10:21:20.103000+0000" };
const newer = { id: "1ytzzzz", createdAt: "2026-12-26T00:30:00.000000+0000" };
const ours = { id: "1ytnaww", createdAt: "2026-12-26T00:06:48.331000+0000" };
it.each([
  ["the feed lists the post", [newer, ours, older], false],
  ["an older post is listed without it", [newer, older], true],
  ["the feed does not reach back that far", [newer], false],
])("reads the community feed when %s", async (_name, posts, missing) => {
  const open = vi.fn().mockResolvedValue({ url: "" });
  await expect(
    redditFeedOmitsPost(
      { open, readRedditPublicFeed: () => Promise.resolve(posts) },
      permalink,
      publishedAt,
    ),
  ).resolves.toBe(missing);
  expect(open).toHaveBeenCalledWith("https://www.reddit.com/r/smp/new/");
});
