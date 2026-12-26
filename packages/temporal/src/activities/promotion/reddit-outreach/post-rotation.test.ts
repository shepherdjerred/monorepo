import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { promotionTarget } from "#activities/promotion/manifest.ts";
import type * as PublicReceipt from "#activities/promotion/publication/public-receipt.ts";
import {
  readPromotionState,
  updatePromotionState,
  type PromotionStore,
} from "#activities/promotion/store.ts";
import { memoryPromotionStore } from "#activities/promotion/test-support.ts";
import {
  initialPromotionState,
  type PromotionState,
} from "#shared/promotion/model.ts";
import { visibleRedditPostToday } from "#activities/promotion/publication/recheck-reddit.ts";
import { selectRedditPosts } from "#shared/promotion/cadence.ts";

const capture = vi.hoisted(() => vi.fn());
vi.mock(
  "#activities/promotion/publication/public-receipt.ts",
  async (importOriginal) => ({
    ...(await importOriginal<typeof PublicReceipt>()),
    capturePublicRedditReceipt: capture,
  }),
);
vi.mock("#activities/promotion/transport.ts", () => ({
  promotionBrowserConnection: () => ({
    baseUrl: "http://browser",
    token: "fixture",
  }),
}));

type Status = PromotionState["attempts"][number]["status"];
const first = "reddit-smp";
const backup = "reddit-mcservers";

function post(targetId: string, day: string, status: Status) {
  const attemptedAt = `${day}T00:30:00.000Z`;
  return {
    occurrenceId: `storm-promotion/${targetId}/${day}`,
    attemptedAt,
    settledAt: attemptedAt,
    status,
    contentHash: "fixture",
    contentExcerpt: "The Storm [SMP]",
    receiptUrl: `${promotionTarget(targetId).url}comments/abc/storm/`,
    evidenceKey: null,
    beforeSubmission: [],
  };
}

function community(targetId: string, posts: [string, Status][]) {
  return {
    ...initialPromotionState(targetId, 900),
    attempts: posts.map(([day, status]) => post(targetId, day, status)),
  };
}

it("posts where it waited longest and backs up with the best record", () => {
  const due = [
    community("reddit-minecraftserver", [
      ["2026-12-01", "verified"],
      ["2026-12-20", "filtered"],
    ]),
    community(backup, [
      ["2026-12-10", "verified"],
      ["2026-12-22", "verified"],
    ]),
    community("reddit-minecraftsmps", [["2026-12-15", "filtered"]]),
  ];
  expect(selectRedditPosts(due)).toEqual(["reddit-minecraftsmps", backup]);
  expect(selectRedditPosts([...due, community(first, [])])[0]).toBe(first);
  expect(selectRedditPosts(due.slice(0, 1))).toEqual([
    "reddit-minecraftserver",
  ]);
  expect(selectRedditPosts([])).toEqual([]);
});

it("ignores runs that never posted when it picks the longest wait", () => {
  const due = [
    community(backup, [["2026-12-10", "verified"]]),
    community(first, [
      ["2026-12-01", "verified"],
      ["2026-12-24", "no-action"],
    ]),
  ];
  expect(selectRedditPosts(due)[0]).toBe(first);
});

async function seed(store: PromotionStore, status: Status, day: string) {
  await updatePromotionState(store, first, (state) => ({
    ...state,
    attempts: [post(first, day, status)],
  }));
}

function check(store: PromotionStore) {
  return visibleRedditPostToday({
    target: promotionTarget(backup),
    store,
    occurrenceId: "backup-run",
    signal: new AbortController().signal,
  });
}

beforeEach(() => {
  // 17:00 Pacific on December 25.
  vi.useFakeTimers({ now: Date.parse("2026-12-26T01:00:00Z") });
  capture.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

it("stands the backup down while the first post is public", async () => {
  const store = memoryPromotionStore();
  await seed(store, "verified", "2026-12-26");
  capture.mockResolvedValue({ removed: false, missingFromFeed: false });
  await expect(check(store)).resolves.toBe(first);
});

it.each([
  ["removed", { removed: true, missingFromFeed: false }],
  ["held out of the feed", { removed: false, missingFromFeed: true }],
])("lets the backup post when the first post was %s", async (_name, page) => {
  const store = memoryPromotionStore();
  await seed(store, "verified", "2026-12-26");
  capture.mockResolvedValue({ ...page, screenshotKey: "removed.png" });
  await expect(check(store)).resolves.toBeNull();
  const state = await readPromotionState(store, first);
  expect(state.attempts[0]).toMatchObject({
    status: "filtered",
    moderation: { evidenceKey: "removed.png" },
  });
});

it.each([
  ["filtered", "2026-12-26"],
  ["uncertain", "2026-12-26"],
  ["verified", "2026-12-25"],
] as const)(
  "lets the backup post after a %s post from %s",
  async (status, day) => {
    const store = memoryPromotionStore();
    await seed(store, status, day);
    await expect(check(store)).resolves.toBeNull();
    expect(capture).not.toHaveBeenCalled();
  },
);
