import { ExploreCardSelectionError } from "#src/explore-match/card-selection-error.ts";
import type { ExploreAgentParams } from "#src/explore/analysis/agent-types.ts";
import {
  getExploreQuotaStatus,
  resetExploreRateLimitStateForTests,
  tryStartExploreTurn,
} from "#src/explore/rate-limit.ts";
import {
  exploreFailureCode,
  runPersistedExploreTurn,
} from "#src/explore/runs/run-turn.ts";
import { ExploreBudgetError } from "#src/explore/spending/ledger.ts";
import { loadExploreTranscript, startExploreTurn } from "#src/explore/store.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testAccountId, testScoutUserId } from "#src/testing/test-ids.ts";
import {
  ReportAiPreviewSummarySchema,
  type ExploreStreamEvent,
  type ReportAiPreviewSummary,
} from "@scout-for-lol/data";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import * as Sentry from "@sentry/bun";
import {
  scoutExploreBudgetRejectionsTotal,
  scoutExploreInvalidCardSelectionsTotal,
} from "#src/metrics/explore.ts";

vi.mock("@sentry/bun", async (importOriginal) => ({
  ...(await importOriginal<typeof Sentry>()),
  captureException: vi.fn(),
}));

const { prisma } = createTestDatabase("explore-run-turn-test");
const userDiscordId = testAccountId("73");
const userId = testScoutUserId(userDiscordId);

const QUERY_PREVIEW: ReportAiPreviewSummary =
  ReportAiPreviewSummarySchema.parse({
    columns: [
      { key: "label", label: "Champion", format: "text" },
      { key: "games", label: "Games", format: "integer" },
    ],
    rows: [
      {
        label: "Ahri",
        values: [{ column: "games", value: 12 }],
      },
    ],
    visualizationRows: [],
    rowsReturned: 1,
    rowsScanned: 12,
    renderKind: "TABLE",
  });

const successfulAgent = async (params: ExploreAgentParams) => {
  await params.emit({
    type: "tool_call",
    toolCallId: "call-1",
    toolName: "run_report_query",
    message: "Running query.",
    details: null,
    rawInput: null,
  });
  await params.emit({
    type: "tool_result",
    toolCallId: "call-1",
    toolName: "run_report_query",
    status: "succeeded",
    message: "Got results.",
    durationMs: 7,
    details: null,
    rawOutput: null,
  });
  return {
    answer: {
      answer: "Ahri wins most often.",
      title: "Most frequent winners",
      queryText: "SELECT champion, wins FROM match_participants",
      includeVisualization: false,
      matchCards: [],
      loadoutCards: [],
      caveats: ["Tracked matches only."],
      followUps: [],
      coachOptions: null,
    },
    preview: null,
    visualization: null,
    matchCards: [],
    loadoutCards: [],
  };
};

// A tool-only turn runs no ScoutQL, so its answer carries queryText: null
// and nothing downstream may require a preview or a chart.
const dareOnlyAgent = async (params: ExploreAgentParams) => {
  await params.emit({
    type: "tool_result",
    toolCallId: "call-bb",
    toolName: "list_dares",
    status: "succeeded",
    message: "Got Dare results.",
    durationMs: 3,
    details: null,
    rawOutput: null,
  });
  return {
    answer: {
      answer: "You are up 12 BB this month.",
      title: "Dare progress",
      queryText: null,
      includeVisualization: false,
      matchCards: [],
      loadoutCards: [],
      caveats: [],
      followUps: [],
      coachOptions: null,
    },
    preview: null,
    visualization: null,
    matchCards: [],
    loadoutCards: [],
  };
};

const failingAgent = async (params: ExploreAgentParams) => {
  await params.emit({ type: "answer_delta", text: "Partial evidence." });
  throw new Error("provider failed");
};

const invalidCardAgent = async (params: ExploreAgentParams) => {
  await params.emit({ type: "answer_delta", text: "Your best game was" });
  throw new ExploreCardSelectionError(
    "match",
    "Explore match card NA1_1 was not returned as card-supported by the latest query",
  );
};

const inputLimitAgent = () =>
  Promise.reject(new ExploreBudgetError("input_limit"));

beforeEach(async () => {
  vi.mocked(Sentry.captureException).mockClear();
  scoutExploreInvalidCardSelectionsTotal.reset();
  scoutExploreBudgetRejectionsTotal.reset();
  resetExploreRateLimitStateForTests();
  await prisma.scoutInteractiveRun.deleteMany();
  await prisma.exploreMessage.deleteMany();
  await prisma.exploreConversation.deleteMany();
  await prisma.user.deleteMany();
  await prisma.user.create({
    data: {
      id: userId,
      discordIdentity: { create: { discordUserId: userDiscordId } },
      discordUsername: "runner",
    },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function preparedTurn() {
  const startedBase = await startExploreTurn(prisma, {
    conversationId: null,
    userId,
    question: "Who wins most often?",
    attach: { kind: "leaf" },
  });
  const started = { ...startedBase, question: "Who wins most often?" };
  const transcript = await loadExploreTranscript(
    prisma,
    started.conversationId,
    userId,
    started.messageId,
  );
  if (transcript === null) {
    throw new Error("Expected prepared transcript.");
  }
  const ticket = tryStartExploreTurn({ userId }, Date.now());
  if (!ticket.allowed) {
    throw new Error("Expected a rate-limit ticket.");
  }
  return { started, history: transcript.messages, ticket };
}

async function runWithRunRow(executeAgent: typeof failingAgent) {
  const prepared = await preparedTurn();
  await prisma.scoutInteractiveRun.create({
    data: {
      id: prepared.ticket.runId,
      kind: "explore",
      ownerId: userId,
      conversationId: prepared.started.conversationId,
      payload: "{}",
    },
  });
  const terminal = await runPersistedExploreTurn(
    {
      ...prepared,
      identity: { userId },
      guildIds: [],
      surface: "web",
      emit: () => Promise.resolve(),
    },
    { client: prisma, executeAgent, now: Date.now, timeoutMs: 10_000 },
  );
  return { prepared, terminal };
}

describe("shared persisted Explore turn", () => {
  test("persists a successful answer, title, trace, and charged quota", async () => {
    const prepared = await preparedTurn();
    const events: ExploreStreamEvent[] = [];

    const terminal = await runPersistedExploreTurn(
      {
        ...prepared,
        identity: { userId },
        guildIds: [],
        surface: "web",
        emit: (event) => {
          events.push(event);
          return Promise.resolve();
        },
      },
      {
        client: prisma,
        executeAgent: successfulAgent,
        now: Date.now,
        timeoutMs: 10_000,
      },
    );

    expect(terminal.type).toBe("final");
    expect(terminal.outcome).toBe("succeeded");
    if (terminal.type !== "final") {
      throw new Error("Expected a final Explore terminal event.");
    }
    expect(terminal.message.matchCards).toEqual([]);
    const streamFinal = events.find((event) => event.type === "final");
    expect(streamFinal).not.toBeUndefined();
    if (streamFinal?.type !== "final") {
      throw new Error("Expected the final event to be emitted.");
    }
    expect(streamFinal.message).not.toHaveProperty("matchCards");
    const transcript = await loadExploreTranscript(
      prisma,
      prepared.started.conversationId,
      userId,
    );
    expect(transcript?.conversation.title).toBe("Most frequent winners");
    expect(transcript?.messages[1]?.content).toBe("Ahri wins most often.");
    expect(transcript?.messages[1]?.trace).toEqual([
      {
        toolCallId: "call-1",
        toolName: "run_report_query",
        message: "Got results.",
        status: "succeeded",
        durationMs: 7,
        details: null,
        rawInput: null,
        rawOutput: null,
      },
    ]);
    expect(getExploreQuotaStatus({ userId }).activeRun).toBe(false);
    expect(getExploreQuotaStatus({ userId }).quota[0]?.used).toBe(1);
  });

  test("persists a Dare-only answer with no ScoutQL, preview, or visualization", async () => {
    const prepared = await preparedTurn();

    const terminal = await runPersistedExploreTurn(
      {
        ...prepared,
        identity: { userId },
        guildIds: [],
        surface: "web",
        emit: () => Promise.resolve(),
      },
      {
        client: prisma,
        executeAgent: dareOnlyAgent,
        now: Date.now,
        timeoutMs: 10_000,
      },
    );

    expect(terminal.type).toBe("final");
    expect(terminal.outcome).toBe("succeeded");
    const transcript = await loadExploreTranscript(
      prisma,
      prepared.started.conversationId,
      userId,
    );
    expect(transcript?.messages[1]?.content).toBe(
      "You are up 12 BB this month.",
    );
    expect(transcript?.messages[1]?.queryText).toBeNull();
    expect(transcript?.messages[1]?.preview).toBeNull();
    expect(transcript?.messages[1]?.visualization).toBeNull();
  });
});

describe("persisted Explore failure handling", () => {
  test("durable failure categories preserve cause without persisting private details", () => {
    expect(
      exploreFailureCode(
        "failed",
        new ExploreCardSelectionError("match", "private query"),
      ),
    ).toBe("explore:invalid_match_card");
    expect(
      exploreFailureCode(
        "failed",
        new ExploreCardSelectionError("loadout", "private query"),
      ),
    ).toBe("explore:invalid_loadout_card");
    expect(exploreFailureCode("failed", new ExploreBudgetError())).toBe(
      "explore:budget_exceeded",
    );
    expect(
      exploreFailureCode("failed", new ExploreBudgetError("input_limit")),
    ).toBe("explore:budget_exceeded");
    expect(exploreFailureCode("stopped", new Error("private data"))).toBe(
      "explore:stopped",
    );
    expect(exploreFailureCode("interrupted", new Error("private data"))).toBe(
      "explore:interrupted",
    );
  });
  test("salvages streamed prose after an agent failure and releases the slot", async () => {
    const { prepared, terminal } = await runWithRunRow(failingAgent);

    expect(terminal.type).toBe("final");
    expect(terminal.outcome).toBe("failed");
    const run = await prisma.scoutInteractiveRun.findUniqueOrThrow({
      where: { id: prepared.ticket.runId },
    });
    expect(run.lastError).toBe("explore:execution_failed");
    expect(Sentry.captureException).toHaveBeenCalledOnce();
    if (terminal.type === "final") {
      expect(terminal.message.content).toBe("Partial evidence.");
      expect(terminal.message.caveats).toContain(
        "This answer was interrupted by an error before it finished.",
      );
    }
    expect(getExploreQuotaStatus({ userId }).activeRun).toBe(false);
  });

  test("a failure after the full answer is saved keeps the full answer", async () => {
    const prepared = await preparedTurn();
    let failedOnce = false;

    const terminal = await runPersistedExploreTurn(
      {
        ...prepared,
        identity: { userId },
        guildIds: [],
        surface: "web",
        // The answer is already saved when the final event is emitted; a
        // failure there must not relabel a finished answer as cut off.
        emit: (event) => {
          if (!failedOnce && event.type === "final") {
            failedOnce = true;
            return Promise.reject(new Error("client went away"));
          }
          return Promise.resolve();
        },
      },
      {
        client: prisma,
        executeAgent: successfulAgent,
        now: Date.now,
        timeoutMs: 10_000,
      },
    );

    expect(terminal.outcome).toBe("failed");
    if (terminal.type !== "final") {
      throw new Error("Expected the saved answer to be returned.");
    }
    expect(terminal.message.content).toBe("Ahri wins most often.");
    expect(terminal.message.caveats).not.toContain(
      "This answer was interrupted by an error before it finished.",
    );
    const transcript = await loadExploreTranscript(
      prisma,
      prepared.started.conversationId,
      userId,
    );
    expect(transcript?.messages[1]?.caveats).not.toContain(
      "This answer was interrupted by an error before it finished.",
    );
  });

  test("a zero-prose cancellation rolls back its generated title", async () => {
    const prepared = await preparedTurn();
    const caller = new AbortController();
    const cancelAfterTitle = prisma.$extends({
      query: {
        exploreConversation: {
          async updateMany({ args, query }) {
            const result = await query(args);
            if (result.count > 0 && !caller.signal.aborted) {
              caller.abort("Stopped while applying the generated title.");
            }
            return result;
          },
        },
      },
    });

    const terminal = await runPersistedExploreTurn(
      {
        ...prepared,
        identity: { userId },
        guildIds: [],
        surface: "web",
        abortSignal: caller.signal,
        abortOutcome: () => "stopped",
        emit: () => Promise.resolve(),
      },
      {
        client: cancelAfterTitle,
        executeAgent: successfulAgent,
        now: Date.now,
        timeoutMs: 10_000,
      },
    );

    expect(terminal.type).toBe("error");
    expect(terminal.outcome).toBe("stopped");
    const transcript = await loadExploreTranscript(
      prisma,
      prepared.started.conversationId,
      userId,
    );
    expect(transcript?.conversation.title).toBe("Who wins most often?");
    expect(transcript?.messages).toHaveLength(1);
    expect(transcript?.messages[0]?.role).toBe("user");
  });

  test("the first cancellation source determines the outcome", async () => {
    const prepared = await preparedTurn();
    const caller = new AbortController();
    const timeoutAgent = async (params: ExploreAgentParams) =>
      await new Promise<never>((_resolve, reject) => {
        params.abortSignal.addEventListener(
          "abort",
          () => {
            caller.abort("Stop arrived after the timeout.");
            reject(new Error("timed out"));
          },
          { once: true },
        );
      });

    const terminal = await runPersistedExploreTurn(
      {
        ...prepared,
        identity: { userId },
        guildIds: [],
        surface: "web",
        abortSignal: caller.signal,
        abortOutcome: () => "stopped",
        emit: () => Promise.resolve(),
      },
      {
        client: prisma,
        executeAgent: timeoutAgent,
        now: Date.now,
        timeoutMs: 5,
      },
    );

    expect(terminal.type).toBe("error");
    expect(terminal.outcome).toBe("interrupted");
  });
});

describe("Explore visualization attachment", () => {
  test("drops a query preview unless the agent opted to attach it", async () => {
    const prepared = await preparedTurn();
    const terminal = await runPersistedExploreTurn(
      {
        ...prepared,
        identity: { userId },
        guildIds: [],
        surface: "web",
        emit: () => Promise.resolve(),
      },
      {
        client: prisma,
        executeAgent: async (params) => ({
          ...(await successfulAgent(params)),
          preview: QUERY_PREVIEW,
        }),
        now: Date.now,
        timeoutMs: 10_000,
      },
    );

    expect(terminal.type).toBe("final");
    const transcript = await loadExploreTranscript(
      prisma,
      prepared.started.conversationId,
      userId,
    );
    expect(transcript?.messages[1]?.queryText).toBe(
      "SELECT champion, wins FROM match_participants",
    );
    expect(transcript?.messages[1]?.preview).toBeNull();
    expect(transcript?.messages[1]?.visualization).toBeNull();
  });

  test("persists a query preview when the agent attaches a visualization", async () => {
    const prepared = await preparedTurn();
    const terminal = await runPersistedExploreTurn(
      {
        ...prepared,
        identity: { userId },
        guildIds: [],
        surface: "web",
        emit: () => Promise.resolve(),
      },
      {
        client: prisma,
        executeAgent: async (params) => {
          const result = await successfulAgent(params);
          return {
            ...result,
            answer: { ...result.answer, includeVisualization: true },
            preview: QUERY_PREVIEW,
          };
        },
        now: Date.now,
        timeoutMs: 10_000,
      },
    );

    expect(terminal.type).toBe("final");
    const transcript = await loadExploreTranscript(
      prisma,
      prepared.started.conversationId,
      userId,
    );
    expect(transcript?.messages[1]?.preview).toEqual(QUERY_PREVIEW);
  });
});

describe("invalid Explore card selections", () => {
  test("an invalid model card selection is rejected and counted, not reported", async () => {
    const { prepared, terminal } = await runWithRunRow(invalidCardAgent);

    expect(terminal.outcome).toBe("failed");
    const run = await prisma.scoutInteractiveRun.findUniqueOrThrow({
      where: { id: prepared.ticket.runId },
    });
    expect(run.lastError).toBe("explore:invalid_match_card");
    expect(Sentry.captureException).not.toHaveBeenCalled();
    const emitted = await scoutExploreInvalidCardSelectionsTotal.get();
    expect(
      emitted.values.find((series) => series.labels.card_type === "match")
        ?.value,
    ).toBe(1);
    expect(getExploreQuotaStatus({ userId }).activeRun).toBe(false);
  });
});

describe("Explore budget refusals", () => {
  test("a turn over the input limit is refused and counted, not reported", async () => {
    const { prepared, terminal } = await runWithRunRow(inputLimitAgent);

    expect(terminal.outcome).toBe("failed");
    const run = await prisma.scoutInteractiveRun.findUniqueOrThrow({
      where: { id: prepared.ticket.runId },
    });
    expect(run.lastError).toBe("explore:budget_exceeded");
    expect(Sentry.captureException).not.toHaveBeenCalled();
    const emitted = await scoutExploreBudgetRejectionsTotal.get();
    expect(
      emitted.values.find((series) => series.labels.reason === "input_limit")
        ?.value,
    ).toBe(1);
    expect(getExploreQuotaStatus({ userId }).activeRun).toBe(false);
  });
});
