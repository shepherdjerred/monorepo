import { describe, expect, it, vi } from "vitest";
import {
  memoryPromotionStore,
  redditNextPage as next,
} from "#activities/promotion/test-support.ts";
import {
  redditCheckpointKey,
  RedditScanCheckpointSchema,
} from "./checkpoint.ts";
import {
  runIncrementalRedditDiscovery,
  type RedditIncrementalInput,
} from "./incremental.ts";

const now = Date.parse("2026-11-20T12:00:00Z");
type Post = { id: string; createdAt: string; pinned?: boolean };
function post(id: string, time = now - 60_000): Post {
  return { id, createdAt: new Date(time).toISOString() };
}
function fixture(): RedditIncrementalInput<Post> {
  return {
    store: memoryPromotionStore(),
    subreddits: ["MinecraftServer"],
    preview: false,
    now,
    maxAgeHours: 24,
    postLimit: 1500,
    pageLimit: 12,
    signal: new AbortController().signal,
    readPage: async () => ({ posts: [post("first")], after: null }),
    process: async ({ posts }) => ({
      settledIds: posts.map((item) => item.id),
    }),
    shouldStop: () => {
      return;
    },
  };
}
async function checkpoint(input: RedditIncrementalInput<Post>) {
  const found = await input.store.read(
    redditCheckpointKey("MinecraftServer", input.preview),
    RedditScanCheckpointSchema,
  );
  if (found === undefined) throw new Error("Test checkpoint missing");
  return found.value;
}

describe("Reddit durable incremental windows", () => {
  it("starts with the previous 15 minutes and completes only the frozen window", async () => {
    const input = fixture();
    const process = vi.fn(input.process);
    input.readPage = async () => ({
      posts: [post("fresh"), post("old", now - 16 * 60_000)],
      after: next(),
    });
    const result = await runIncrementalRedditDiscovery({ ...input, process });
    expect(result).toMatchObject({
      stopReason: "exhausted",
      inspected: 2,
      pages: 1,
    });
    expect(process).toHaveBeenCalledWith(
      expect.objectContaining({
        since: now - 15 * 60_000,
        until: now,
        posts: [post("fresh")],
      }),
    );
    expect(await checkpoint(input)).toMatchObject({
      completedThrough: new Date(now).toISOString(),
      pending: null,
    });
  });

  it("persists each settled row even if processing later throws and replays only unfinished rows", async () => {
    const input = fixture();
    const onCoverage = vi.fn<NonNullable<typeof input.onCoverage>>();
    input.readPage = async () => ({
      posts: [post("first"), post("second")],
      after: null,
    });
    const interrupted = {
      ...input,
      onCoverage,
      process: async ({ settle }: Parameters<typeof input.process>[0]) => {
        await settle(["first"], "scored");
        throw new Error("worker stopped during second row");
      },
    };
    await expect(runIncrementalRedditDiscovery(interrupted)).rejects.toThrow(
      "worker stopped",
    );
    expect(await checkpoint(input)).toMatchObject({
      pending: { until: new Date(now).toISOString(), after: null },
      settled: { first: post("first").createdAt },
    });
    expect(onCoverage).toHaveBeenLastCalledWith({
      subreddit: "MinecraftServer",
      since: new Date(now - 15 * 60_000).toISOString(),
      until: new Date(now).toISOString(),
      found: 2,
      scored: 1,
      skipped: 0,
      pending: 1,
      complete: false,
    });
    const process = vi.fn(input.process);
    await runIncrementalRedditDiscovery({
      ...input,
      now: now + 15 * 60_000,
      process,
      onCoverage,
    });
    expect(process.mock.calls[0]?.[0].posts.map((item) => item.id)).toEqual([
      "second",
    ]);
    expect(process.mock.calls[0]?.[0].until).toBe(now);
    expect(await checkpoint(input)).toMatchObject({
      completedThrough: new Date(now).toISOString(),
      pending: null,
    });
    expect(onCoverage).toHaveBeenLastCalledWith({
      subreddit: "MinecraftServer",
      since: new Date(now - 15 * 60_000).toISOString(),
      until: new Date(now).toISOString(),
      found: 1,
      scored: 0,
      skipped: 1,
      pending: 0,
      complete: true,
    });
  });

  it("follows Next from an empty listing page before closing the window", async () => {
    const input = fixture();
    const onCoverage = vi.fn<NonNullable<typeof input.onCoverage>>();
    const readPage = vi.fn(async ({ after }: { after: string | null }) =>
      after === null
        ? { posts: [], after: next() }
        : { posts: [post("second")], after: null },
    );
    await runIncrementalRedditDiscovery({ ...input, readPage, onCoverage });
    expect(readPage.mock.calls.map(([page]) => page.after)).toEqual([
      null,
      next(),
    ]);
    expect(onCoverage).toHaveBeenCalledWith(
      expect.objectContaining({ found: 0, pending: 0, complete: false }),
    );
    expect(onCoverage).toHaveBeenLastCalledWith(
      expect.objectContaining({ found: 1, skipped: 1, complete: true }),
    );
  });

  it("retains the current page when a thread budget interrupts a partially settled page", async () => {
    const input = fixture();
    input.readPage = async () => ({
      posts: [post("first"), post("second")],
      after: next(),
    });
    const result = await runIncrementalRedditDiscovery({
      ...input,
      process: async ({ settle }) => {
        await settle(["first"]);
        return { stopReason: "thread-budget" };
      },
    });
    expect(result.stopReason).toBe("thread-budget");
    expect(await checkpoint(input)).toMatchObject({
      pending: { after: null },
      completedThrough: new Date(now - 15 * 60_000).toISOString(),
    });
  });

  it("resumes from the last validated Next page and keeps newly arrived posts for the following window", async () => {
    const input = fixture();
    const first = await runIncrementalRedditDiscovery({
      ...input,
      pageLimit: 1,
      readPage: async () => ({ posts: [post("first")], after: next() }),
    });
    expect(first.stopReason).toBe("listing-page-limit");
    const readPage = vi.fn(async () => ({
      posts: [post("arrived-later", now + 60_000), post("second")],
      after: null,
    }));
    const process = vi.fn(input.process);
    await runIncrementalRedditDiscovery({
      ...input,
      now: now + 15 * 60_000,
      readPage,
      process,
    });
    expect(readPage).toHaveBeenCalledWith(
      expect.objectContaining({ after: next() }),
    );
    expect(process.mock.calls[0]?.[0].posts.map((item) => item.id)).toEqual([
      "second",
    ]);
    expect(await checkpoint(input)).toMatchObject({
      completedThrough: new Date(now).toISOString(),
    });
    const nextProcess = vi.fn(input.process);
    await runIncrementalRedditDiscovery({
      ...input,
      now: now + 30 * 60_000,
      readPage,
      process: nextProcess,
    });
    expect(nextProcess.mock.calls[0]?.[0].posts.map((item) => item.id)).toEqual(
      ["arrived-later"],
    );
  });

  it("restarts an expired page once while retaining already settled IDs", async () => {
    const input = fixture();
    await runIncrementalRedditDiscovery({
      ...input,
      pageLimit: 1,
      readPage: async () => ({ posts: [post("first")], after: next() }),
    });
    const expired = new Error("expired cursor");
    const readPage = vi.fn(async ({ after }: { after: string | null }) => {
      if (after !== null) throw expired;
      return { posts: [post("first"), post("second")], after: null };
    });
    const process = vi.fn(input.process);
    const result = await runIncrementalRedditDiscovery({
      ...input,
      readPage,
      process,
      isExpiredCursor: (error) => error === expired,
    });
    expect(result.stopReason).toBe("exhausted");
    expect(readPage.mock.calls.map(([page]) => page.after)).toEqual([
      next(),
      null,
    ]);
    expect(process.mock.calls[0]?.[0].posts.map((item) => item.id)).toEqual([
      "second",
    ]);
  });
});

describe("blocked Reddit listing pages", () => {
  it("rewinds a blocked cursor without revisiting or completing its window until the next sweep", async () => {
    const input = fixture();
    await runIncrementalRedditDiscovery({
      ...input,
      pageLimit: 1,
      readPage: async () => ({ posts: [post("first")], after: next() }),
    });
    const before = await checkpoint(input);
    const readPage = vi
      .fn<typeof input.readPage>()
      .mockResolvedValueOnce("blocked")
      .mockResolvedValueOnce({ posts: [post("other")], after: null });
    const result = await runIncrementalRedditDiscovery({
      ...input,
      now: now + 5 * 60_000,
      subreddits: ["MinecraftServer", "MinecraftSMPs"],
      readPage,
    });
    expect(result).toMatchObject({
      stopReason: "blocked",
      pages: 2,
      completedCommunities: ["MinecraftSMPs"],
    });
    expect(readPage.mock.calls.map(([page]) => page.after)).toEqual([
      next(),
      null,
    ]);
    expect(await checkpoint(input)).toEqual({
      ...before,
      pending: { ...before.pending, after: null, visited: [] },
    });

    const process = vi.fn(input.process);
    readPage.mockResolvedValueOnce({
      posts: [post("first"), post("second")],
      after: null,
    });
    await runIncrementalRedditDiscovery({
      ...input,
      readPage,
      process,
      now: now + 10 * 60_000,
    });
    expect(readPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ after: null }),
    );
    expect(process).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ posts: [post("second")], until: now }),
    );
  });

  it("charges the blocked first page to the sweep budget without marking it complete", async () => {
    const input = fixture();
    const result = await runIncrementalRedditDiscovery({
      ...input,
      subreddits: ["MinecraftServer", "MinecraftSMPs"],
      pageLimit: 1,
      readPage: async () => "blocked",
    });
    expect(result).toMatchObject({
      stopReason: "listing-page-limit",
      pages: 1,
      completedCommunities: [],
    });
    expect(await checkpoint(input)).toMatchObject({ pending: { after: null } });
  });
});

describe("incremental Reddit scan boundaries", () => {
  it("keeps preview checkpoints independent from live progress", async () => {
    const input = fixture();
    await runIncrementalRedditDiscovery({ ...input, preview: true });
    const process = vi.fn(input.process);
    await runIncrementalRedditDiscovery({ ...input, process });
    expect(process).toHaveBeenCalledTimes(1);
    expect(process.mock.calls[0]?.[0].posts.map((item) => item.id)).toEqual([
      "first",
    ]);
    expect(redditCheckpointKey("MinecraftServer", true)).not.toBe(
      redditCheckpointKey("MinecraftServer", false),
    );
  });

  it("does not let an old pinned post stop chronological pagination", async () => {
    const input = fixture();
    const readPage = vi.fn(async ({ after }: { after: string | null }) =>
      after === null
        ? {
            posts: [
              { ...post("pinned", now - 25 * 3_600_000), pinned: true },
              post("first"),
            ],
            after: next(),
          }
        : { posts: [post("second")], after: null },
    );
    const result = await runIncrementalRedditDiscovery({
      ...input,
      readPage,
      isPinned: (item) => item.pinned === true,
    });
    expect(result.pages).toBe(2);
    expect(readPage).toHaveBeenCalledTimes(2);
  });

  it("expires unread backlog older than the configured 24h bound", async () => {
    const input = fixture();
    await runIncrementalRedditDiscovery({
      ...input,
      pageLimit: 1,
      readPage: async () => ({ posts: [post("first")], after: next() }),
    });
    const later = now + 25 * 3_600_000;
    const process = vi.fn(input.process);
    const readPage = vi.fn(async () => ({
      posts: [post("new", later - 60_000)],
      after: null,
    }));
    await runIncrementalRedditDiscovery({
      ...input,
      now: later,
      readPage,
      process,
    });
    expect(readPage).toHaveBeenCalledWith(
      expect.objectContaining({ after: null }),
    );
    expect(process.mock.calls[0]?.[0].since).toBe(later - 24 * 3_600_000);
    expect(await checkpoint(input)).toMatchObject({
      settled: { new: post("new", later - 60_000).createdAt },
    });
    const state = await checkpoint(input);
    expect(state.settled).not.toHaveProperty("first");
  });

  it("preserves unread rows when a listing ignores the remaining distinct-post limit", async () => {
    const input = fixture();
    const readPage = overflowingPage;
    const result = await runIncrementalRedditDiscovery({
      ...input,
      postLimit: 2,
      readPage,
    });
    expect(result).toMatchObject({ inspected: 2, stopReason: "scan-limit" });
    expect(await checkpoint(input)).toMatchObject({ pending: { after: null } });
    const process = vi.fn(input.process);
    await runIncrementalRedditDiscovery({ ...input, readPage, process });
    expect(process.mock.calls[0]?.[0].posts.map((item) => item.id)).toEqual([
      "three",
    ]);
  });

  it("does not advance when the processor omits a durable disposition", async () => {
    const input = fixture();
    const result = await runIncrementalRedditDiscovery({
      ...input,
      process: async () => ({}),
    });
    expect(result.stopReason).toBe("unsettled-page");
    expect(await checkpoint(input)).toMatchObject({ pending: { after: null } });
  });

  it("normalizes Old Reddit timestamps before checkpointing", async () => {
    const input = fixture();
    const createdAt = post("first").createdAt;
    await runIncrementalRedditDiscovery({
      ...input,
      readPage: async () => ({
        posts: [{ id: "first", createdAt: createdAt.replace("Z", "+00:00") }],
        after: null,
      }),
    });
    const state = await checkpoint(input);
    expect(state.settled).toEqual({ first: createdAt });
  });

  it("applies the 1,500-listing ceiling to the incremental browser path", async () => {
    const input = fixture();
    let rows = 0;
    const result = await runIncrementalRedditDiscovery({
      ...input,
      pageLimit: 80,
      readPage: async ({ after }) => {
        const offset =
          after === null ? 0 : Number(new URL(after).searchParams.get("count"));
        return {
          posts: Array.from({ length: 25 }, (_, index) =>
            post(`p${String(offset + index)}`),
          ),
          after: `https://old.reddit.com/r/MinecraftServer/new/?count=${String(offset + 25)}&after=t3_p${String(offset + 24)}`,
        };
      },
      process: async ({ posts }) => {
        rows += posts.length;
        return { settledIds: posts.map(({ id }) => id) };
      },
    });
    expect(result).toMatchObject({
      stopReason: "scan-limit",
      inspected: 1500,
      pages: 60,
    });
    expect(rows).toBe(1500);
  });

  it("rejects a processor settling a row outside the current page", async () => {
    const input = fixture();
    await expect(
      runIncrementalRedditDiscovery({
        ...input,
        process: async ({ settle }) => {
          await settle(["unseen"]);
          return {};
        },
      }),
    ).rejects.toThrow("outside its current page");
  });
});

it("includes late-visible posts in a 30-minute rescan without resettling previous posts", async () => {
  const input = fixture();
  const settled = post("settled");
  const late = post("late", now - 9 * 60_000);
  const fresh = post("fresh", now + 60_000);
  const older = post("older", now - 26 * 60_000);
  await runIncrementalRedditDiscovery({
    ...input,
    readPage: async () => ({ posts: [settled], after: null }),
  });
  const process = vi.fn(input.process);
  const onCoverage = vi.fn<NonNullable<typeof input.onCoverage>>();
  await runIncrementalRedditDiscovery({
    ...input,
    now: now + 5 * 60_000,
    readPage: async () => ({
      posts: [fresh, settled, late, older],
      after: null,
    }),
    process,
    onCoverage,
  });
  expect(process).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ since: now - 25 * 60_000, posts: [fresh, late] }),
  );
  expect(onCoverage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      found: 2,
      skipped: 2,
      pending: 0,
      complete: true,
    }),
  );
});

it("recognizes the cutoff from an already settled row without requesting another page", async () => {
  const input = fixture();
  const previousSweep = now - 35 * 60_000;
  const settled = post("settled", previousSweep - 60_000);
  await runIncrementalRedditDiscovery({
    ...input,
    now: previousSweep,
    readPage: async () => ({ posts: [settled], after: null }),
  });
  const fresh = post("fresh");
  const readPage = vi.fn(async () => ({
    posts: [fresh, settled],
    after: next(),
  }));
  const process = vi.fn(input.process);
  const result = await runIncrementalRedditDiscovery({
    ...input,
    readPage,
    process,
  });
  expect(result).toMatchObject({ stopReason: "exhausted", pages: 1 });
  expect(readPage).toHaveBeenCalledTimes(1);
  expect(process).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ since: previousSweep, posts: [fresh] }),
  );
});

it("follows Next when a visibly unsorted page includes a row before the cutoff", async () => {
  const input = fixture();
  const first = post("first");
  const second = post("second", now - 2 * 60_000);
  const old = post("old", now - 16 * 60_000);
  const readPage = vi.fn(async ({ after }: { after: string | null }) =>
    after === null
      ? { posts: [old, first], after: next() }
      : { posts: [second], after: null },
  );
  const process = vi.fn(input.process);
  const onCoverage = vi.fn<NonNullable<typeof input.onCoverage>>();
  const result = await runIncrementalRedditDiscovery({
    ...input,
    readPage,
    process,
    onCoverage,
  });
  expect(result).toMatchObject({ stopReason: "exhausted", pages: 2 });
  expect(process.mock.calls.map(([page]) => page.posts)).toEqual([
    [first],
    [second],
  ]);
  expect(onCoverage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      found: 2,
      skipped: 2,
      pending: 0,
      complete: true,
    }),
  );
});

async function overflowingPage() {
  return { posts: [post("one"), post("two"), post("three")], after: null };
}
