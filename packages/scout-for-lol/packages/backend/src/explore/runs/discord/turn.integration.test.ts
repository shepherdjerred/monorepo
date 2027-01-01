import { DiscordGuildIdSchema } from "@scout-for-lol/domain/identity/discord.ts";
import { afterAll, beforeEach, expect, test, vi } from "vitest";
import {
  DiscordAccountIdSchema,
  ExploreTurnRequestSchema,
} from "@scout-for-lol/data";
import { testScoutUserId } from "#src/testing/test-ids.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { appendExploreAnswer } from "#src/explore/store.ts";
import {
  getExploreQuotaStatus,
  resetExploreRateLimitStateForTests,
} from "#src/explore/rate-limit.ts";
import { runDurableDiscordExploreTurn } from "#src/explore/runs/discord/turn.ts";
import {
  ExploreRunManager,
  ExploreRunRateLimitedError,
} from "#src/explore/runs/run-manager.ts";
import { ExploreDurablePayloadSchema } from "#src/explore/runs/durable-payload.ts";
import type { startReservedDurableExploreRun } from "#src/explore/runs/durable-runs.ts";

const { prisma } = createTestDatabase("discord-durable-turn");
const discordUserId = DiscordAccountIdSchema.parse("100000000000000001");
const userId = testScoutUserId(discordUserId);
const guildId = DiscordGuildIdSchema.parse("200000000000000002");

beforeEach(async () => {
  resetExploreRateLimitStateForTests();
  await prisma.scoutInteractiveRun.deleteMany();
  await prisma.exploreMessage.deleteMany();
  await prisma.exploreConversation.deleteMany();
  await prisma.user.upsert({
    where: { id: userId },
    update: {},
    create: {
      id: userId,
      discordIdentity: { create: { discordUserId } },
      discordUsername: "durable-turn",
      discordAvatar: null,
    },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

function discordRequest(question = "Who wins most often?") {
  return {
    identity: { userId, pool: "server" as const },
    request: ExploreTurnRequestSchema.parse({
      conversationId: null,
      question,
      attach: { kind: "leaf" },
    }),
    guildIds: [guildId],
  };
}

test("Discord reserves a shared durable run, reads durable quota, and skips in-memory quota charging", async () => {
  const startDurableRun = vi.fn<typeof startReservedDurableExploreRun>(
    async ({ summary, started }) => {
      const row = await prisma.scoutInteractiveRun.findUniqueOrThrow({
        where: { id: summary.runId },
      });
      expect(row.state).toBe("PENDING");
      expect(
        ExploreDurablePayloadSchema.parse(JSON.parse(row.payload)),
      ).toMatchObject({
        surface: "discord",
        guildIds: [guildId],
        started: expect.objectContaining({
          conversationId: started.conversationId,
          messageId: started.messageId,
          question: "Who wins most often?",
        }),
      });
      const answer = await appendExploreAnswer(prisma, {
        conversationId: started.conversationId,
        parentMessageId: started.messageId,
        guildIds: [guildId],
        expectedCurrentLeafId: started.expectedCurrentLeafId,
        answer: {
          answer: "Ahri wins most often.",
          title: null,
          queryText: null,
          includeVisualization: false,
          caveats: [],
          followUps: [],
          coachOptions: null,
          matchCards: [],
          loadoutCards: [],
        },
        preview: null,
        visualization: null,
        trace: [],
      });
      await completeRunWithAnswer(row.id, answer.id, "COMPLETED", "succeeded");
    },
  );
  const { manager, result } = await runDiscordTurnWith(startDurableRun);

  expect(result.type).toBe("final");
  if (result.type !== "final") throw new Error("No saved answer");
  expect(result.message.content).toBe("Ahri wins most often.");
  expect(result.outcome).toBe("succeeded");
  expect(startDurableRun).toHaveBeenCalledTimes(1);
  // Local placeholder was settled and in-memory question buckets were not charged.
  expect(manager.list(userId)).toEqual([]);
  const inMemoryMinute = getExploreQuotaStatus({
    userId,
    pool: "server",
  }).quota.find((entry) => entry.scope === "user" && entry.window === "minute");
  expect(inMemoryMinute?.used).toBe(0);
  // Returned quota reflects the durable PostgreSQL counter.
  const durableMinute = result.quota.find(
    (entry) => entry.scope === "user" && entry.window === "minute",
  );
  expect(durableMinute?.used).toBe(1);
});

test("an ambiguous Temporal start leaves the run recoverable and blocks a second execution", async () => {
  let reservedRunId: string | null = null;
  const startDurableRun = vi.fn<typeof startReservedDurableExploreRun>(
    async ({ summary }) => {
      reservedRunId = summary.runId;
      throw new Error("start response lost");
    },
  );
  const manager = new ExploreRunManager({
    client: prisma,
    startDurableRun,
  });

  await expect(
    runDurableDiscordExploreTurn(discordRequest(), {
      database: prisma,
      manager,
    }),
  ).rejects.toThrow("start response lost");
  if (reservedRunId === null) throw new Error("expected reserved run id");
  expect(
    await prisma.scoutInteractiveRun.findUniqueOrThrow({
      where: { id: reservedRunId },
    }),
  ).toMatchObject({ state: "PENDING", outcome: null });

  let rejection: unknown;
  try {
    await runDurableDiscordExploreTurn(discordRequest("Second question?"), {
      database: prisma,
      manager,
    });
  } catch (error) {
    rejection = error;
  }
  expect(rejection).toBeInstanceOf(ExploreRunRateLimitedError);
  if (!(rejection instanceof ExploreRunRateLimitedError)) {
    throw new TypeError("expected rate limited error");
  }
  const durableMinute = rejection.rejection.quota.find(
    (entry) => entry.scope === "user" && entry.window === "minute",
  );
  expect(durableMinute?.used).toBe(1);
  expect(startDurableRun).toHaveBeenCalledTimes(1);
  expect(await prisma.scoutInteractiveRun.count()).toBe(1);
  expect(await prisma.exploreConversation.count()).toBe(1);
});

test("returns salvaged partial answer as final when a failed run saved one", async () => {
  const startDurableRun = vi.fn<typeof startReservedDurableExploreRun>(
    async ({ summary, started }) => {
      const salvaged = await appendExploreAnswer(prisma, {
        conversationId: started.conversationId,
        parentMessageId: started.messageId,
        guildIds: [guildId],
        expectedCurrentLeafId: started.expectedCurrentLeafId,
        answer: {
          answer: "Partial answer before failure.",
          title: null,
          queryText: null,
          includeVisualization: false,
          caveats: [],
          followUps: [],
          coachOptions: null,
          matchCards: [],
          loadoutCards: [],
        },
        preview: null,
        visualization: null,
        trace: [],
      });
      await completeRunWithAnswer(
        summary.runId,
        salvaged.id,
        "FAILED",
        "failed",
      );
    },
  );
  const { result } = await runDiscordTurnWith(startDurableRun);

  expect(result.type).toBe("final");
  if (result.type !== "final") throw new Error("expected salvaged final");
  expect(result.outcome).toBe("failed");
  expect(result.message.content).toBe("Partial answer before failure.");
});

async function completeRunWithAnswer(
  runId: string,
  resultMessageId: string,
  state: "COMPLETED" | "FAILED",
  outcome: "succeeded" | "failed",
): Promise<void> {
  await prisma.scoutInteractiveRun.update({
    where: { id: runId },
    data: {
      state,
      outcome,
      providerAttemptAt: new Date(),
      resultMessageId,
      completedAt: new Date(),
    },
  });
}

async function runDiscordTurnWith(
  startDurableRun: typeof startReservedDurableExploreRun,
  question?: string,
) {
  const manager = new ExploreRunManager({
    client: prisma,
    startDurableRun,
  });
  return {
    manager,
    result: await runDurableDiscordExploreTurn(discordRequest(question), {
      database: prisma,
      manager,
    }),
  };
}
