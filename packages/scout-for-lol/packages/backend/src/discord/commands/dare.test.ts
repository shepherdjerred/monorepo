import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  DiscordAccountIdSchema,
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  ExploreMessageSchema,
} from "@scout-for-lol/data";
import {
  getExploreQuotaStatus,
  resetExploreRateLimitStateForTests,
} from "#src/explore/rate-limit.ts";
import { ExploreRunRateLimitedError } from "#src/explore/runs/run-manager.ts";
import { accountTransaction } from "#src/testing/accounts/account-transaction.ts";
import { testScoutUserId } from "#src/testing/test-ids.ts";
import type { DareCommandInteraction } from "#src/discord/commands/dare-interaction.ts";

const dbMocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  dareFindFirst: vi.fn(),
}));

vi.mock("#src/database/index.ts", () => ({
  prisma: {
    $transaction: dbMocks.transaction,
    dare: { findFirst: dbMocks.dareFindFirst },
  },
}));

const { replyDare } = await import("#src/discord/commands/dare.ts");

const SERVER_ID = DiscordGuildIdSchema.parse("100000000000000091");
const CHANNEL_ID = DiscordChannelIdSchema.parse("100000000000000092");
const USER_ID = DiscordAccountIdSchema.parse("100000000000000093");
const ACCOUNT_ID = testScoutUserId(USER_ID);
const CONVERSATION_ID = "11111111-1111-4111-8111-111111111111";

function fakeDareInteraction(text = "I dare Alice to win on Ahri") {
  const edits: unknown[] = [];
  const followUps: unknown[] = [];
  const interaction: DareCommandInteraction = {
    id: "interaction-1",
    guildId: SERVER_ID,
    channelId: CHANNEL_ID,
    user: { id: USER_ID },
    options: {
      getSubcommand: () => "",
      getString: () => text,
      getInteger: () => 0,
      getUser: () => ({ id: USER_ID, bot: false }),
    },
    replied: false,
    deferred: true,
    reply: () => Promise.resolve(undefined),
    deferReply: () => Promise.resolve(undefined),
    editReply: (options) => {
      edits.push(options);
      return Promise.resolve(undefined);
    },
    followUp: (options) => {
      followUps.push(options);
      return Promise.resolve(undefined);
    },
  };
  return { interaction, edits, followUps };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetExploreRateLimitStateForTests();
  dbMocks.transaction.mockImplementation(accountTransaction(USER_ID));
  dbMocks.dareFindFirst.mockResolvedValue(null);
});

describe("/dare", () => {
  test("routes through durable Explore turn without charging in-memory quota", async () => {
    const fake = fakeDareInteraction();
    const runTurn = vi.fn(async () => ({
      type: "final" as const,
      conversationId: CONVERSATION_ID,
      message: ExploreMessageSchema.parse({
        id: "22222222-2222-4222-8222-222222222222",
        role: "assistant",
        content: "Which Alice did you mean?",
        createdAt: "2026-12-05T00:00:00.000Z",
      }),
      quota: [],
      outcome: "succeeded" as const,
    }));

    await replyDare(fake.interaction, SERVER_ID, USER_ID, {
      isDaresPolicyEnabled: () => Promise.resolve(true),
      dareExplore: {
        isExploreGuildAllowed: () => true,
        runTurn,
      },
    });

    expect(runTurn).toHaveBeenCalledWith({
      identity: { userId: ACCOUNT_ID, pool: "server" },
      request: expect.objectContaining({
        conversationId: null,
        attach: { kind: "leaf" },
        question: expect.stringContaining("I dare Alice to win on Ahri"),
      }),
      guildIds: [SERVER_ID],
      originChannelId: CHANNEL_ID,
    });
    expect(dbMocks.dareFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          originConversationId: CONVERSATION_ID,
          challengerDiscordId: USER_ID,
        }),
      }),
    );
    expect(JSON.stringify(fake.edits)).toContain("Which Alice did you mean?");
    expect(JSON.stringify(fake.edits)).toContain(CONVERSATION_ID);
    const inMemoryMinute = getExploreQuotaStatus({
      userId: ACCOUNT_ID,
      pool: "server",
    }).quota.find(
      (entry) => entry.scope === "user" && entry.window === "minute",
    );
    expect(inMemoryMinute?.used).toBe(0);
  });

  test("replies with the durable refusal message when rate limited", async () => {
    const fake = fakeDareInteraction();
    await replyDare(fake.interaction, SERVER_ID, USER_ID, {
      isDaresPolicyEnabled: () => Promise.resolve(true),
      dareExplore: {
        isExploreGuildAllowed: () => true,
        runTurn: () =>
          Promise.reject(
            new ExploreRunRateLimitedError({
              allowed: false,
              quota: [],
              retryAfterSeconds: 30,
              reason: "You already have an Explore answer running.",
            }),
          ),
      },
    });

    expect(fake.edits).toEqual([
      { content: "You already have an Explore answer running." },
    ]);
  });
});
