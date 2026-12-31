import {
  DiscordGuildIdSchema,
  type DiscordGuildId,
} from "@scout-for-lol/domain/identity/discord.ts";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import {
  type InteractionEditReplyOptions,
  type InteractionReplyOptions,
  MessageFlags,
} from "discord.js";
import type { ExploreRunOutcome } from "@scout-for-lol/data";
import type { ExploreAgentParams } from "#src/explore/analysis/agent-types.ts";
import { resolveExploreModel } from "#src/config/dynamic.ts";
import { resetConfigurationForTests } from "#src/configuration.ts";
import {
  executeScout,
  executeScoutFollowUp,
  type ScoutAskInteraction,
  type ScoutFollowUpInteraction,
} from "#src/discord/commands/scout.ts";
import type { ScoutAskImage } from "#src/discord/scout/ask-image.ts";
import { resetExploreRateLimitStateForTests } from "#src/explore/rate-limit.ts";
import type {
  DiscordExploreTurnInput,
  DiscordExploreTurnResult,
} from "#src/explore/runs/discord/turn.ts";
import {
  ExploreRunManager,
  ExploreRunRateLimitedError,
} from "#src/explore/runs/run-manager.ts";
import type { ExploreAgentRunner } from "#src/explore/runs/run-manager-types.ts";
import { loadExploreTranscript } from "#src/explore/store.ts";
import { scoutTestVisualization } from "#src/discord/scout/test-fixtures.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testAccountId, testScoutUserId } from "#src/testing/test-ids.ts";

const { prisma } = createTestDatabase("discord-scout-command-test");
const userId = testAccountId("81");
const allowedGuild = DiscordGuildIdSchema.parse("100000000000000081");
const originalAllowlist = Bun.env["EXPLORE_GUILD_ALLOWLIST"];
const originalOrigin = Bun.env["WEB_APP_ORIGIN"];

beforeEach(async () => {
  resetExploreRateLimitStateForTests();
  Bun.env["EXPLORE_GUILD_ALLOWLIST"] = allowedGuild;
  Bun.env["WEB_APP_ORIGIN"] = "https://beta.scout-for-lol.com/";
  resetConfigurationForTests();
  await prisma.exploreMessage.deleteMany();
  await prisma.exploreConversation.deleteMany();
  await prisma.user.deleteMany();
  // An account whose key is not the asker's Discord ID.
  await prisma.user.create({
    data: {
      id: testScoutUserId(userId),
      discordIdentity: { create: { discordUserId: userId } },
      discordUsername: "old-name",
      discordAvatar: "old-avatar",
      discordAccessToken: "access-token",
      discordRefreshToken: "refresh-token",
      tokenExpiresAt: new Date("2026-09-01T00:00:00.000Z"),
    },
  });
});

afterEach(() => {
  if (originalAllowlist === undefined) {
    delete Bun.env["EXPLORE_GUILD_ALLOWLIST"];
  } else {
    Bun.env["EXPLORE_GUILD_ALLOWLIST"] = originalAllowlist;
  }
  if (originalOrigin === undefined) {
    delete Bun.env["WEB_APP_ORIGIN"];
  } else {
    Bun.env["WEB_APP_ORIGIN"] = originalOrigin;
  }
  resetConfigurationForTests();
});

afterAll(async () => {
  await prisma.$disconnect();
});

function fakeInteraction(input?: {
  guildId?: DiscordGuildId | null;
  question?: string;
  image?: ScoutAskImage;
}) {
  const replies: InteractionReplyOptions[] = [];
  const edits: InteractionEditReplyOptions[] = [];
  const followUps: InteractionReplyOptions[] = [];
  let deferred = 0;
  const interaction: ScoutAskInteraction = {
    guildId: input?.guildId === undefined ? allowedGuild : input.guildId,
    user: { id: userId, username: "fresh-name", avatar: "fresh-avatar" },
    options: {
      getSubcommand: () => "ask",
      getString: () => input?.question ?? "Who wins most often?",
      getAttachment: () => input?.image ?? null,
    },
    deferReply: () => {
      deferred++;
      return Promise.resolve(undefined);
    },
    reply: (options) => {
      replies.push(options);
      return Promise.resolve(undefined);
    },
    editReply: (options) => {
      edits.push(options);
      return Promise.resolve(undefined);
    },
    followUp: (options) => {
      followUps.push(options);
      return Promise.resolve(undefined);
    },
  };
  return { interaction, replies, edits, followUps, deferred: () => deferred };
}

const successfulAgent = async (_params: ExploreAgentParams) => ({
  answer: {
    answer: "Ahri wins most often.",
    title: "Most frequent winners",
    queryText: "SELECT champion, wins FROM match_participants",
    includeVisualization: true,
    matchCards: [],
    loadoutCards: [],
    caveats: ["Tracked matches only."],
    followUps: [],
    coachOptions: null,
  },
  preview: null,
  visualization: scoutTestVisualization,
  matchCards: [],
  loadoutCards: [],
});

const interruptedAgent = async (params: ExploreAgentParams) => {
  await params.emit({ type: "answer_delta", text: "The sample suggests" });
  throw new Error("provider disconnected");
};

type TestDiscordTurnRunner = (
  input: DiscordExploreTurnInput,
) => Promise<DiscordExploreTurnResult>;

function inlineRun(executeAgent: ExploreAgentRunner): TestDiscordTurnRunner {
  return async (input) => {
    const manager = new ExploreRunManager({
      client: prisma,
      runAgent: executeAgent,
      timeoutMs: 10_000,
      inlineExecutionForTests: true,
    });
    try {
      const run = await manager.start(
        input.identity,
        input.request,
        input.guildIds,
        { surface: "discord" },
      );
      const deferred = Promise.withResolvers<ExploreRunOutcome>();
      let errorMessage: string | null = null;
      const unsubscribe = manager.subscribe(
        run.runId,
        input.identity.userId,
        (event) => {
          if (event.type === "error") errorMessage = event.message;
          if (event.type === "done") deferred.resolve(event.outcome);
        },
      );
      const outcome =
        unsubscribe === null
          ? (manager.outcome(run.runId, input.identity.userId) ?? "failed")
          : await deferred.promise;
      unsubscribe?.();
      const transcript = await loadExploreTranscript(
        prisma,
        run.conversationId,
        input.identity.userId,
      );
      const answer = transcript?.messages.at(-1);
      if (answer?.role === "assistant") {
        return {
          type: "final",
          conversationId: run.conversationId,
          message: answer,
          quota: [],
          outcome,
        };
      }
      return {
        type: "error",
        conversationId: run.conversationId,
        message: errorMessage ?? "Scout could not finish this answer.",
        outcome,
        retryAfterSeconds: null,
        quota: null,
      };
    } finally {
      await manager.shutdown();
    }
  };
}

const throwingRun: TestDiscordTurnRunner = () =>
  Promise.reject(new Error("runner setup failed"));

const successfulRun = inlineRun(successfulAgent);

describe("/scout ask", () => {
  test("rejects DMs, unallowlisted guilds, and invalid questions privately", async () => {
    for (const input of [
      { guildId: null, question: "Who wins?" },
      {
        guildId: DiscordGuildIdSchema.parse("100000000000000082"),
        question: "Who wins?",
      },
      { guildId: allowedGuild, question: " ".repeat(10) },
      { guildId: allowedGuild, question: "x".repeat(2001) },
      // An attachment Scout will not read is refused before it is fetched.
      {
        guildId: allowedGuild,
        question: "What went wrong?",
        image: {
          name: "notes.pdf",
          url: "https://cdn.discordapp.com/attachments/1/2/notes.pdf",
          contentType: "application/pdf",
          size: 2048,
        },
      },
      {
        guildId: allowedGuild,
        question: "What went wrong?",
        image: {
          name: "board.png",
          url: "https://example.com/board.png",
          contentType: "image/png",
          size: 2048,
        },
      },
    ]) {
      const fake = fakeInteraction(input);
      await executeScout(fake.interaction, {
        client: prisma,
        runTurn: successfulRun,
      });
      expect(fake.replies).toHaveLength(1);
      expect(fake.replies[0]?.flags).toBe(MessageFlags.Ephemeral);
      expect(fake.deferred()).toBe(0);
    }
  });

  test("preserves OAuth tokens, saves a fresh answer, and returns private actions", async () => {
    const first = fakeInteraction();
    await executeScout(first.interaction, {
      client: prisma,
      runTurn: successfulRun,
    });
    const second = fakeInteraction({ question: "Who has the best KDA?" });
    await executeScout(second.interaction, {
      client: prisma,
      runTurn: successfulRun,
    });

    // One account, found by Discord ID and never duplicated.
    expect(
      await prisma.user.findMany({ include: { discordIdentity: true } }),
    ).toEqual([
      expect.objectContaining({
        id: testScoutUserId(userId),
        discordIdentity: expect.objectContaining({ discordUserId: userId }),
        discordUsername: "fresh-name",
        discordAvatar: "fresh-avatar",
        discordAccessToken: "access-token",
        discordRefreshToken: "refresh-token",
      }),
    ]);
    expect(
      await prisma.exploreConversation.count({
        where: { userId: testScoutUserId(userId) },
      }),
    ).toBe(2);
    expect(await prisma.exploreMessage.count()).toBe(4);
    const savedAnswers = await prisma.exploreMessage.findMany({
      where: { role: "assistant" },
      select: { generation: true },
    });
    expect(savedAnswers).toHaveLength(2);
    const expectedGeneration = JSON.stringify({
      model: resolveExploreModel(),
      reasoningEffort: "high",
    });
    expect(
      savedAnswers.every((answer) => answer.generation === expectedGeneration),
    ).toBe(true);
    expect(first.deferred()).toBe(1);
    expect(first.edits).toHaveLength(1);
    const responseJson = JSON.stringify(first.edits[0]);
    expect(responseJson).toContain("Ahri wins most often.");
    expect(responseJson).toContain("Tracked matches only.");
    expect(responseJson).toContain("Open in Explore");
    expect(responseJson).toContain("Post publicly");
    expect(responseJson).toContain(
      "https://beta.scout-for-lol.com/app/explore/",
    );
    expect(responseJson).toContain('"parse":[]');
    expect(first.edits[0]).toHaveProperty("embeds");
    expect(first.edits[0]).not.toHaveProperty("files");
    expect(responseJson).toContain("Win rates");
    expect(responseJson).toContain("Aurora");
  });

  test("renders a salvaged partial answer as a publishable saved result", async () => {
    const interruptedRun = inlineRun(interruptedAgent);
    const fake = fakeInteraction();

    await executeScout(fake.interaction, {
      client: prisma,
      runTurn: interruptedRun,
    });

    const responseJson = JSON.stringify(fake.edits[0]);
    expect(responseJson).toContain("The sample suggests");
    expect(responseJson).toContain("interrupted by an error");
    expect(responseJson).toContain("Post publicly");
  });

  test("a refused run takes its saved question back", async () => {
    const before = await prisma.exploreConversation.count();
    const refused = fakeInteraction({ question: "Refused question?" });
    await executeScout(refused.interaction, {
      client: prisma,
      runTurn: () =>
        Promise.reject(
          new ExploreRunRateLimitedError({
            allowed: false,
            quota: [],
            retryAfterSeconds: 30,
            reason: "Another answer is still running.",
          }),
        ),
    });
    expect(JSON.stringify(refused.edits)).toContain(
      "Another answer is still running.",
    );
    expect(await prisma.exploreConversation.count()).toBe(before);
    expect(
      await prisma.exploreMessage.count({
        where: { content: "Refused question?" },
      }),
    ).toBe(0);
  });

  test("releases the per-user slot when command setup fails", async () => {
    const failed = fakeInteraction();
    await expect(
      executeScout(failed.interaction, {
        client: prisma,
        runTurn: throwingRun,
      }),
    ).rejects.toThrow("runner setup failed");

    const retry = fakeInteraction({ question: "Can I retry now?" });
    await executeScout(retry.interaction, {
      client: prisma,
      runTurn: successfulRun,
    });
    expect(JSON.stringify(retry.edits)).toContain("Ahri wins most often.");
  });
});

async function followingAgent(params: ExploreAgentParams) {
  const base = await successfulAgent(params);
  return {
    ...base,
    answer: {
      ...base.answer,
      followUps: ["How does that change in ranked solo?"],
      coachOptions: null,
    },
  };
}
const followingRun = inlineRun(followingAgent);

/** The custom id of the first follow-up button on the last private reply. */
function followUpCustomId(edits: InteractionEditReplyOptions[]): string {
  const ids = [
    ...JSON.stringify(edits.at(-1)).matchAll(/scout:1:follow:[^"]+/g),
  ];
  const first = ids[0]?.[0];
  if (first === undefined) throw new Error("No follow-up button rendered.");
  return first;
}

function fakeButton(customId: string, clicker = userId) {
  const edits: InteractionEditReplyOptions[] = [];
  const interaction: ScoutFollowUpInteraction = {
    customId,
    guildId: allowedGuild,
    user: { id: clicker, username: "fresh-name", avatar: null },
    deferReply: () => Promise.resolve(undefined),
    editReply: (options) => {
      edits.push(options);
      return Promise.resolve(undefined);
    },
    followUp: () => Promise.resolve(undefined),
  };
  return { interaction, edits };
}

describe("follow-up buttons", () => {
  test("renders the answer's follow-ups as buttons that continue the conversation", async () => {
    const ask = fakeInteraction();
    await executeScout(ask.interaction, {
      client: prisma,
      runTurn: followingRun,
    });
    const customId = followUpCustomId(ask.edits);
    expect(JSON.stringify(ask.edits.at(-1))).toContain(
      "How does that change in ranked solo?",
    );

    const click = fakeButton(customId);
    await executeScoutFollowUp(click.interaction, {
      client: prisma,
      runTurn: followingRun,
    });

    expect(await prisma.exploreConversation.count()).toBe(1);
    const questions = await prisma.exploreMessage.findMany({
      where: { role: "user" },
      orderBy: { createdAt: "asc" },
    });
    expect(questions.map((message) => message.content)).toEqual([
      "Who wins most often?",
      "How does that change in ranked solo?",
    ]);
    expect(JSON.stringify(click.edits.at(-1))).toContain(
      "Ahri wins most often.",
    );
  });

  test("someone else's click cannot continue the conversation", async () => {
    const ask = fakeInteraction();
    await executeScout(ask.interaction, {
      client: prisma,
      runTurn: followingRun,
    });

    const click = fakeButton(followUpCustomId(ask.edits), testAccountId("82"));
    await executeScoutFollowUp(click.interaction, {
      client: prisma,
      runTurn: followingRun,
    });

    expect(JSON.stringify(click.edits)).toContain("could not be found");
    expect(await prisma.exploreMessage.count({ where: { role: "user" } })).toBe(
      1,
    );
  });
});
