import { testScoutUserId } from "#src/testing/test-ids.ts";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  DiscordAccountIdSchema,
  ExploreMessageSchema,
} from "@scout-for-lol/data";

const mocks = vi.hoisted(() => ({
  subscribeDurableExploreRun: vi.fn(),
  loadExploreRunResult: vi.fn(),
  settleDurablePlaceholder: vi.fn(),
}));

vi.mock("#src/database/index.ts", () => ({
  prisma: { __mockDb: true },
}));

vi.mock("#src/explore/runs/durable-runs.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  subscribeDurableExploreRun: mocks.subscribeDurableExploreRun,
}));

vi.mock("#src/explore/runs/run-manager.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  exploreRunManager: {
    settleDurablePlaceholder: mocks.settleDurablePlaceholder,
  },
}));

vi.mock("#src/explore/store.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  loadExploreRunResult: mocks.loadExploreRunResult,
}));

const { awaitExploreRunOutcome, awaitExploreRunResult } =
  await import("#src/explore/runs/await-outcome.ts");

const USER_DISCORD_ID = DiscordAccountIdSchema.parse("160509172704739328");
const USER_ID = testScoutUserId(USER_DISCORD_ID);
const RUN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONVERSATION_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function noop(): void {
  // No cleanup needed in stubbed subscriptions.
}

function savedAnswer() {
  return {
    answer: ExploreMessageSchema.parse({
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      role: "assistant",
      content: "Ahri wins most often.",
      createdAt: "2026-12-05T00:00:00.000Z",
    }),
    spokenContent: "Ahri wins most often.",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("awaitExploreRunOutcome", () => {
  test("resolves terminal outcome and unsubscribes", async () => {
    const unsubscribe = vi.fn();
    mocks.subscribeDurableExploreRun.mockImplementation(
      async (
        _db: unknown,
        _runId: string,
        _userId: string,
        subscriber: (event: { type: string; outcome?: string }) => void,
      ) => {
        queueMicrotask(() => {
          subscriber({ type: "snapshot" });
          subscriber({ type: "done", outcome: "succeeded" });
        });
        return unsubscribe;
      },
    );

    const outcome = await awaitExploreRunOutcome({
      runId: RUN_ID,
      userId: USER_ID,
    });

    expect(outcome).toBe("succeeded");
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  test("throws when the durable run cannot be observed", async () => {
    mocks.subscribeDurableExploreRun.mockResolvedValueOnce(null);

    await expect(
      awaitExploreRunOutcome({ runId: RUN_ID, userId: USER_ID }),
    ).rejects.toThrow(`Explore run ${RUN_ID} could not be observed`);
  });

  test("returns null and unsubscribes when aborted while waiting", async () => {
    const unsubscribe = vi.fn();
    const controller = new AbortController();
    mocks.subscribeDurableExploreRun.mockResolvedValueOnce(unsubscribe);

    const pending = awaitExploreRunOutcome({
      runId: RUN_ID,
      userId: USER_ID,
      signal: controller.signal,
    });
    await Promise.resolve();
    controller.abort();

    expect(await pending).toBeNull();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  test("returns null immediately without subscribing when signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    expect(
      await awaitExploreRunOutcome({
        runId: RUN_ID,
        userId: USER_ID,
        signal: controller.signal,
      }),
    ).toBeNull();
    expect(mocks.subscribeDurableExploreRun).not.toHaveBeenCalled();
  });
});

describe("awaitExploreRunResult", () => {
  test("loads saved result on success and settles durable placeholder", async () => {
    const result = savedAnswer();
    mocks.subscribeDurableExploreRun.mockImplementation(
      async (
        _db: unknown,
        _runId: string,
        _userId: string,
        subscriber: (event: { type: string; outcome?: string }) => void,
      ) => {
        subscriber({ type: "done", outcome: "succeeded" });
        return noop;
      },
    );
    mocks.loadExploreRunResult.mockResolvedValueOnce(result);

    const awaited = await awaitExploreRunResult({
      runId: RUN_ID,
      conversationId: CONVERSATION_ID,
      userId: USER_ID,
    });

    expect(awaited).toEqual({
      aborted: false,
      outcome: "succeeded",
      result,
    });
    expect(mocks.settleDurablePlaceholder).toHaveBeenCalledWith(
      RUN_ID,
      "succeeded",
    );
  });

  test("skips loadExploreRunResult on failure by default, but loads when loadOnFailure is true", async () => {
    mocks.subscribeDurableExploreRun.mockImplementation(
      async (
        _db: unknown,
        _runId: string,
        _userId: string,
        subscriber: (event: { type: string; outcome?: string }) => void,
      ) => {
        subscriber({ type: "done", outcome: "failed" });
        return noop;
      },
    );

    const skipped = await awaitExploreRunResult({
      runId: RUN_ID,
      conversationId: CONVERSATION_ID,
      userId: USER_ID,
    });
    expect(skipped).toEqual({
      aborted: false,
      outcome: "failed",
      result: null,
    });
    expect(mocks.loadExploreRunResult).not.toHaveBeenCalled();

    const salvaged = savedAnswer();
    mocks.loadExploreRunResult.mockResolvedValueOnce(salvaged);
    const loaded = await awaitExploreRunResult({
      runId: RUN_ID,
      conversationId: CONVERSATION_ID,
      userId: USER_ID,
      loadOnFailure: true,
    });
    expect(loaded).toEqual({
      aborted: false,
      outcome: "failed",
      result: salvaged,
    });
    expect(mocks.settleDurablePlaceholder).toHaveBeenCalledTimes(2);
  });

  test("still settles durable placeholder when loadExploreRunResult throws", async () => {
    mocks.subscribeDurableExploreRun.mockImplementation(
      async (
        _db: unknown,
        _runId: string,
        _userId: string,
        subscriber: (event: { type: string; outcome?: string }) => void,
      ) => {
        subscriber({ type: "done", outcome: "succeeded" });
        return noop;
      },
    );
    mocks.loadExploreRunResult.mockRejectedValueOnce(
      new Error("db read error"),
    );

    await expect(
      awaitExploreRunResult({
        runId: RUN_ID,
        conversationId: CONVERSATION_ID,
        userId: USER_ID,
      }),
    ).rejects.toThrow("db read error");
    expect(mocks.settleDurablePlaceholder).toHaveBeenCalledWith(
      RUN_ID,
      "succeeded",
    );
  });

  test("does not settle durable placeholder when wait is aborted", async () => {
    const controller = new AbortController();
    mocks.subscribeDurableExploreRun.mockResolvedValueOnce(noop);

    const pending = awaitExploreRunResult({
      runId: RUN_ID,
      conversationId: CONVERSATION_ID,
      userId: USER_ID,
      signal: controller.signal,
    });
    await Promise.resolve();
    controller.abort();

    expect(await pending).toEqual({ aborted: true });
    expect(mocks.settleDurablePlaceholder).not.toHaveBeenCalled();
    expect(mocks.loadExploreRunResult).not.toHaveBeenCalled();
  });
});
