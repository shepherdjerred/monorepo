import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  DiscordAccountIdSchema,
  DiscordGuildIdSchema,
} from "@scout-for-lol/data";
import type { ScoutInteractiveRun } from "#generated/prisma/client/index.js";
import { testScoutUserId } from "#src/testing/test-ids.ts";
import type { ReportQueryAgentParams } from "#src/reports/ai/report-query-agent.ts";

const mocks = vi.hoisted(() => ({
  handler: vi.fn<(params: ReportQueryAgentParams) => Promise<unknown>>(),
  update: vi.fn(),
  count: vi.fn(),
  findUser: vi.fn(),
}));

vi.mock("#src/database/index.ts", () => ({
  prisma: {
    scoutInteractiveRun: {
      update: mocks.update,
      count: mocks.count,
    },
    scoutCoachTurn: {
      count: vi.fn(async () => 0),
    },
    user: { findUnique: mocks.findUser },
  },
}));

vi.mock("#src/reports/ai/report-query-agent.ts", () => ({
  streamReportQueryAgent: (params: ReportQueryAgentParams) =>
    mocks.handler(params),
}));

const { prisma } = await import("#src/database/index.ts");
const { executeRecoveredReportAi } =
  await import("#src/temporal/interactive-activities.ts");

const OWNER_DISCORD_ID = DiscordAccountIdSchema.parse("900000000000000501");
const OWNER = testScoutUserId(OWNER_DISCORD_ID);
const GUILD = DiscordGuildIdSchema.parse("900000000000000502");
const RUN_ID = "00000000-0000-4000-8000-000000000501";

function makeRun(exempt = false): ScoutInteractiveRun {
  const now = new Date("2026-08-24T12:00:00.000Z");
  return {
    id: RUN_ID,
    kind: "report-ai",
    ownerId: OWNER,
    pool: "server",
    guildId: GUILD,
    conversationId: null,
    state: "RUNNING",
    outcome: null,
    quotaExempt: exempt,
    payload: JSON.stringify({
      edit: {
        guildId: GUILD,
        instructions: "Build a champion leaderboard",
        currentQueryText: null,
        currentTitle: null,
        currentDescription: null,
        sourceCompetitionId: null,
      },
      exempt,
    }),
    partialOutput: null,
    trace: null,
    activity: null,
    preview: null,
    resultMessageId: null,
    lastError: null,
    providerAttemptAt: now,
    stopRequestedAt: null,
    startedAt: now,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

describe("executeRecoveredReportAi batched persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.update.mockResolvedValue({});
    mocks.count.mockResolvedValue(1);
    mocks.findUser.mockResolvedValue({
      id: OWNER,
      discordIdentity: { discordUserId: OWNER_DISCORD_ID },
    });
  });

  test("batches many draft_delta tokens into a single DB update on completion", async () => {
    mocks.handler.mockImplementation(async (params) => {
      await params.emit({ type: "step_started", message: "Working" });
      for (const token of ["SELECT ", "champion", " FROM ", "matches"]) {
        await params.emit({ type: "draft_delta", text: token });
      }
      // Still zero DB writes while tokens are streaming.
      expect(mocks.update).not.toHaveBeenCalled();
      return {
        title: "Champion leaderboard",
        description: null,
        queryText: "SELECT champion FROM matches LIMIT 10",
        explanation: "Based on 20 games.",
        warnings: [],
      };
    });

    const outcome = await executeRecoveredReportAi(
      makeRun(false),
      new AbortController().signal,
      prisma,
    );

    expect(outcome).toEqual({
      status: "completed",
      partialOutputAvailable: true,
    });
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: RUN_ID },
      data: expect.objectContaining({
        partialOutput: "SELECT champion FROM matches",
      }),
    });
    // Durable quota status queried the supplied database.
    expect(mocks.count).toHaveBeenCalled();
  });

  test("flushes buffered partial output even when generation fails mid-stream", async () => {
    mocks.handler.mockImplementation(async (params) => {
      await params.emit({ type: "draft_delta", text: "partial " });
      await params.emit({ type: "draft_delta", text: "draft" });
      expect(mocks.update).not.toHaveBeenCalled();
      throw new Error("provider failure");
    });

    await expect(
      executeRecoveredReportAi(
        makeRun(true),
        new AbortController().signal,
        prisma,
      ),
    ).rejects.toThrow("provider failure");

    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: RUN_ID },
      data: expect.objectContaining({
        partialOutput: "partial draft",
      }),
    });
  });
});
