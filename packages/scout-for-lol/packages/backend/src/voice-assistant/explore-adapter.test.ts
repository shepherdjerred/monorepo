import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  DiscordAccountIdSchema,
  DiscordGuildIdSchema,
  ExploreMessageSchema,
} from "@scout-for-lol/data";
import { accountTransaction } from "#src/testing/accounts/account-transaction.ts";
import { testScoutUserId } from "#src/testing/test-ids.ts";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  startRun: vi.fn(),
  settleRun: vi.fn(),
  subscribeRun: vi.fn(),
  loadResult: vi.fn(),
}));

vi.mock("#src/database/index.ts", () => ({
  prisma: { $transaction: mocks.transaction },
}));

vi.mock("#src/explore/runs/run-manager.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  exploreRunManager: {
    start: mocks.startRun,
    settleDurablePlaceholder: mocks.settleRun,
  },
}));

vi.mock("#src/explore/runs/durable-runs.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  subscribeDurableExploreRun: mocks.subscribeRun,
}));

vi.mock("#src/explore/store.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  loadExploreRunResult: mocks.loadResult,
}));

const { startVoiceExplore } =
  await import("#src/voice-assistant/explore-adapter.ts");

const USER_ID = DiscordAccountIdSchema.parse("160509172704739328");
const ACCOUNT_ID = testScoutUserId(USER_ID);
const GUILD_ID = DiscordGuildIdSchema.parse("100000000000000001");
const RUN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONVERSATION_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function noop(): void {
  // No cleanup needed in stubbed subscriptions.
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.transaction.mockImplementation(accountTransaction(USER_ID));
  mocks.startRun.mockResolvedValue({
    runId: RUN_ID,
    conversationId: CONVERSATION_ID,
    questionMessageId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    leafIdAtStart: null,
    versionCountAtStart: 0,
    startedAt: "2026-12-05T00:00:00.000Z",
  });
});

describe("startVoiceExplore", () => {
  test("awaits durable outcome via shared waiter, loads spoken answer, and settles placeholder", async () => {
    mocks.subscribeRun.mockImplementation(
      async (
        _db: unknown,
        _runId: string,
        _userId: string,
        subscriber: (event: { type: string; outcome?: string }) => void,
      ) => {
        queueMicrotask(() => {
          subscriber({ type: "done", outcome: "succeeded" });
        });
        return noop;
      },
    );
    const answer = ExploreMessageSchema.parse({
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      role: "assistant",
      content: "Full answer.",
      createdAt: "2026-12-05T00:00:00.000Z",
    });
    mocks.loadResult.mockResolvedValueOnce({
      answer,
      spokenContent: "Short spoken answer.",
    });

    const started = await startVoiceExplore({
      userId: USER_ID,
      guildId: GUILD_ID,
      question: "who wins most",
      conversationId: null,
      username: "speaker",
      avatar: null,
    });

    // The speaker's account owns the run, not their Discord ID. They are in a
    // server that uses Scout, so its allowance pays.
    expect(mocks.startRun.mock.calls[0]?.[0]).toEqual({
      userId: ACCOUNT_ID,
      pool: "server",
    });
    expect(started.runId).toBe(RUN_ID);
    expect(started.conversationId).toBe(CONVERSATION_ID);
    expect(await started.completion).toEqual({
      outcome: "succeeded",
      answer,
      spokenContent: "Short spoken answer.",
    });
    expect(mocks.settleRun).toHaveBeenCalledWith(RUN_ID, "succeeded");
  });

  test("returns terminal non-success outcome and settles placeholder without loading answer", async () => {
    mocks.subscribeRun.mockImplementation(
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

    const started = await startVoiceExplore({
      userId: USER_ID,
      guildId: GUILD_ID,
      question: "who wins most",
      conversationId: null,
      username: "speaker",
      avatar: null,
    });

    expect(await started.completion).toEqual({
      outcome: "failed",
      answer: null,
    });
    expect(mocks.loadResult).not.toHaveBeenCalled();
    expect(mocks.settleRun).toHaveBeenCalledWith(RUN_ID, "failed");
  });
});
