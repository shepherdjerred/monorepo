import { describe, expect, it } from "vitest";
import type { RedditRequestPost } from "#activities/promotion/reddit-discovery/model.ts";
import {
  claimRedditAuthor,
  claimRedditReply,
  finishRedditReply,
  readRedditAuthorContact,
  reserveRedditReplyAllowance,
  type RedditReplyRecord,
} from "#activities/promotion/reddit-outreach/ledger.ts";
import { memoryPromotionStore } from "#activities/promotion/test-support.ts";
import { backfillRedditAuthors } from "./backfill-reddit-authors.ts";

function requestPost(id: string, author: string): RedditRequestPost {
  return {
    id,
    subreddit: "MinecraftServer",
    url: `https://www.reddit.com/r/MinecraftServer/comments/${id}/`,
    author,
    title: "looking for a small SMP",
    body: "Java survival",
    createdAt: "2026-11-22T17:00:00Z",
    ownReplyIds: [],
    commentsComplete: true,
    loggedInUsername: "the_storm_mc",
    removed: false,
    locked: false,
    archived: false,
  };
}

async function seed(
  store: ReturnType<typeof memoryPromotionStore>,
  at: string,
  {
    id,
    author,
    status,
  }: { id: string; author: string; status: RedditReplyRecord["status"] },
) {
  const when = new Date(at);
  expect(await reserveRedditReplyAllowance(store, id, 10, when)).not.toBeNull();
  const occurrenceId = `sweep/reply/${id}`;
  expect(
    await claimRedditReply(store, occurrenceId, when, {
      post: requestPost(id, author),
      replyText: "hi! come play",
      relevanceReason: "Seeks a server",
    }),
  ).toBe(true);
  if (status !== "claimed")
    await finishRedditReply(store, {
      postId: id,
      occurrenceId,
      status,
      completedAt: when.toISOString(),
      receiptUrl: null,
      summary: "Fixture",
    });
}

async function fixture() {
  const store = memoryPromotionStore();
  await seed(store, "2026-11-22T18:00:00Z", {
    id: "one",
    author: "Alpha",
    status: "verified",
  });
  await seed(store, "2026-11-22T19:00:00Z", {
    id: "two",
    author: "beta",
    status: "uncertain",
  });
  await seed(store, "2026-11-24T18:00:00Z", {
    id: "three",
    author: "gamma",
    status: "claimed",
  });
  await seed(store, "2026-11-24T19:00:00Z", {
    id: "four",
    author: "delta",
    status: "blocked",
  });
  await seed(store, "2026-11-24T20:00:00Z", {
    id: "seven",
    author: "[deleted]",
    status: "verified",
  });
  await seed(store, "2026-11-25T18:00:00Z", {
    id: "five",
    author: "ALPHA",
    status: "verified",
  });
  // Already indexed by live outreach after the index shipped.
  await seed(store, "2026-11-25T19:00:00Z", {
    id: "six",
    author: "epsilon",
    status: "verified",
  });
  await claimRedditAuthor(store, "epsilon", {
    postId: "six",
    occurrenceId: "sweep/reply/six",
    claimedAt: "2026-11-25T19:00:00.000Z",
  });
  return store;
}

const range = {
  from: new Date("2026-11-21"),
  to: new Date("2026-11-30"),
};

describe("Reddit author contact backfill", () => {
  it("indexes every user a recorded reply may have reached", async () => {
    const store = await fixture();
    const counts = await backfillRedditAuthors(store, {
      ...range,
      apply: true,
    });
    expect(counts).toEqual({
      days: 3,
      posts: 7,
      eligible: 6,
      created: 4,
      existing: 2,
      skipped: 1,
    });
    for (const author of ["alpha", "Beta", "GAMMA", "delta", "epsilon"])
      expect(await readRedditAuthorContact(store, author)).toMatchObject({
        releasedAt: null,
      });
    expect(await readRedditAuthorContact(store, "alpha")).toMatchObject({
      postId: "one",
    });
  });

  it("is idempotent", async () => {
    const store = await fixture();
    await backfillRedditAuthors(store, { ...range, apply: true });
    expect(
      await backfillRedditAuthors(store, { ...range, apply: true }),
    ).toMatchObject({ eligible: 6, created: 0, existing: 6 });
  });

  it("writes nothing in a dry run and reports what it would create", async () => {
    const store = await fixture();
    const put = store.put;
    let writes = 0;
    store.put = async (...args) => {
      writes++;
      return await put(...args);
    };
    expect(
      await backfillRedditAuthors(store, { ...range, apply: false }),
    ).toEqual({
      days: 3,
      posts: 7,
      eligible: 6,
      created: 4,
      existing: 2,
      skipped: 1,
    });
    expect(writes).toBe(0);
    expect(await readRedditAuthorContact(store, "alpha")).toBeUndefined();
  });

  it("limits the walk to the requested dates", async () => {
    const store = await fixture();
    expect(
      await backfillRedditAuthors(store, {
        from: new Date("2026-11-24"),
        to: new Date("2026-11-24"),
        apply: false,
      }),
    ).toMatchObject({ days: 1, posts: 3, eligible: 2, skipped: 1 });
  });
});
