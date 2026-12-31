import { storeTestUser } from "#src/testing/accounts/stored-user.ts";
import { resetConfigurationForTests } from "#src/configuration.ts";
import {
  testAccountId,
  testChannelId,
  testGuildId,
  testScoutUserId,
} from "#src/testing/test-ids.ts";
import { createOfflineTrpcHarness } from "#src/testing/test-trpc-caller.ts";
import { afterAll, beforeEach, describe, expect, test } from "vitest";

/**
 * The harness installs module mocks, so it must run before anything imports
 * the router (see its docblock).
 */
const ALLOWED_GUILD = testGuildId("111111");
const OTHER_GUILD = testGuildId("222222");
const DARE_CHANNEL = testChannelId("333333");

const trpc = await createOfflineTrpcHarness("explore-router-test");

const OWNER = testAccountId("900000010");
const STRANGER = testAccountId("900000011");
const SHARER = testAccountId("900000012");
const LOSER = testAccountId("900000013");

function setAllowlist(value: string | undefined): void {
  if (value === undefined) {
    delete Bun.env["EXPLORE_GUILD_ALLOWLIST"];
  } else {
    Bun.env["EXPLORE_GUILD_ALLOWLIST"] = value;
  }
  resetConfigurationForTests();
}

/**
 * The harness builds a context user without a row, but ExploreConversation has
 * a real FK to User, so the people these tests act as must exist.
 */
async function seedUsers(): Promise<void> {
  for (const discordId of [OWNER, STRANGER, SHARER, LOSER]) {
    await storeTestUser(trpc.prisma, discordId, `user-${discordId}`);
  }
}

beforeEach(async () => {
  await trpc.prisma.confirmationIntent.deleteMany({
    where: { serverId: { in: [ALLOWED_GUILD, OTHER_GUILD] } },
  });
  await trpc.prisma.dare.deleteMany({
    where: { serverId: { in: [ALLOWED_GUILD, OTHER_GUILD] } },
  });
  await trpc.prisma.exploreMessage.deleteMany();
  await trpc.prisma.exploreConversation.deleteMany();
  await seedUsers();
  trpc.setMembership([{ guildId: ALLOWED_GUILD, asAdmin: false }]);
  setAllowlist(ALLOWED_GUILD);
});

afterAll(async () => {
  setAllowlist(undefined);
  await trpc.prisma.$disconnect();
});

describe("explore router", () => {
  test("lazy payloads require ownership or the current shared branch and token", async () => {
    const conversation = await trpc.prisma.exploreConversation.create({
      data: { userId: testScoutUserId(OWNER), title: "Inspection" },
    });
    const answer = await trpc.prisma.exploreMessage.create({
      data: {
        conversationId: conversation.id,
        role: "assistant",
        content: "Skill loaded",
        trace: JSON.stringify([
          {
            toolCallId: "skill-call",
            toolName: "load_skill",
            message: "Loaded",
            status: "succeeded",
            durationMs: 760,
            details: null,
            rawInput: null,
            rawOutput: null,
          },
        ]),
      },
    });
    await trpc.prisma.exploreConversation.update({
      where: { id: conversation.id },
      data: { currentLeafId: answer.id },
    });
    await trpc.prisma.exploreToolPayload.createMany({
      data: [
        {
          conversationId: conversation.id,
          runId: crypto.randomUUID(),
          toolCallId: "skill-call",
          toolName: "load_skill",
          direction: "output",
          payload: JSON.stringify({
            ok: true,
            instructions: "Exact loaded instructions",
            message: "Loaded",
          }),
        },
        {
          conversationId: conversation.id,
          runId: crypto.randomUUID(),
          toolCallId: "other-branch",
          toolName: "load_skill",
          direction: "output",
          payload: JSON.stringify({ instructions: "Other branch" }),
        },
      ],
    });
    const input = {
      conversationId: conversation.id,
      toolCallId: "skill-call",
      direction: "output" as const,
      shareToken: null,
    };
    expect(
      await trpc.authedCaller(OWNER).explore.toolPayload(input),
    ).toMatchObject({ instructions: "Exact loaded instructions" });
    await expect(
      trpc.authedCaller(STRANGER).explore.toolPayload(input),
    ).rejects.toThrow();
    await expect(
      trpc.anonCaller().explore.toolPayload(input),
    ).rejects.toThrow();
    const { shareToken } = await trpc
      .authedCaller(OWNER)
      .explore.share({ conversationId: conversation.id });
    expect(
      await trpc.anonCaller().explore.toolPayload({ ...input, shareToken }),
    ).toMatchObject({ instructions: "Exact loaded instructions" });
    await expect(
      trpc.anonCaller().explore.toolPayload({
        ...input,
        toolCallId: "other-branch",
        shareToken,
      }),
    ).rejects.toThrow();
    await trpc
      .authedCaller(OWNER)
      .explore.revokeShare({ conversationId: conversation.id });
    await expect(
      trpc.anonCaller().explore.toolPayload({ ...input, shareToken }),
    ).rejects.toThrow();
  });
});

describe("explore management authorization", () => {
  test("an anonymous caller is rejected", async () => {
    await expect(trpc.anonCaller().explore.list()).rejects.toThrow();
  });

  test("an unset allowlist denies every signed-in caller", async () => {
    setAllowlist(undefined);
    const caller = trpc.authedCaller();

    expect(await caller.explore.status()).toEqual({
      enabled: false,
      quota: [],
    });
    await expect(caller.explore.list()).rejects.toThrow(/not enabled/i);
  });

  test("membership in no allowlisted server denies access", async () => {
    setAllowlist(OTHER_GUILD);
    const caller = trpc.authedCaller();

    const status = await caller.explore.status();
    expect(status.enabled).toBe(false);
    await expect(caller.explore.list()).rejects.toThrow(/limited to a few/i);
  });

  test("membership in an allowlisted server grants access", async () => {
    const caller = trpc.authedCaller();

    const status = await caller.explore.status();
    expect(status.enabled).toBe(true);
    expect(status.quota.length).toBeGreaterThan(0);
    expect(await caller.explore.list()).toEqual([]);
  });

  test("reloads a confirmation intent's durable outcome for its actor", async () => {
    const dare = await trpc.prisma.dare.create({
      data: {
        serverId: ALLOWED_GUILD,
        channelId: DARE_CHANNEL,
        challengerDiscordId: OWNER,
      },
    });
    const intent = await trpc.prisma.confirmationIntent.create({
      data: {
        kind: "dare_publish",
        serverId: ALLOWED_GUILD,
        dareId: dare.id,
        expectedRevision: 1,
        actorDiscordId: OWNER,
        payload: JSON.stringify({ kind: "dare_publish" }),
        idempotencyKey: "explore-router-durable-intent",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const owner = trpc.authedCaller(OWNER);

    expect(
      await owner.explore.intentStatus({ intentId: intent.id }),
    ).toMatchObject({ state: "pending", kind: "dare_publish", result: null });

    await trpc.prisma.confirmationIntent.update({
      where: { id: intent.id },
      data: {
        consumedAt: new Date(),
        resultJson: JSON.stringify({ kind: "funded" }),
      },
    });
    expect(
      await owner.explore.intentStatus({ intentId: intent.id }),
    ).toMatchObject({
      state: "consumed",
      kind: "dare_publish",
      result: { kind: "funded" },
    });
    await expect(
      trpc.authedCaller(STRANGER).explore.intentStatus({ intentId: intent.id }),
    ).rejects.toThrow(/not found/i);
  });

  test("a conversation is not visible to another signed-in user", async () => {
    const owner = trpc.authedCaller(OWNER);
    const conversation = await trpc.prisma.exploreConversation.create({
      data: {
        userId: testScoutUserId(OWNER),
        title: "Mine",
        messages: {
          create: { role: "user", content: "Which champion?" },
        },
      },
    });

    expect(await owner.explore.list()).toHaveLength(1);

    const stranger = trpc.authedCaller(STRANGER);
    expect(await stranger.explore.list()).toEqual([]);
    await expect(
      stranger.explore.get({ conversationId: conversation.id }),
    ).rejects.toThrow(/not found/i);
    await expect(
      stranger.explore.delete({ conversationId: conversation.id }),
    ).rejects.toThrow(/not found/i);
    await expect(
      stranger.explore.share({ conversationId: conversation.id }),
    ).rejects.toThrow(/not found/i);
  });

  test("sharing returns a token and revoking clears it", async () => {
    const caller = trpc.authedCaller(SHARER);
    const conversation = await trpc.prisma.exploreConversation.create({
      data: {
        userId: testScoutUserId(SHARER),
        title: "Shared",
        messages: {
          create: { role: "user", content: "Which champion?" },
        },
      },
    });

    const { shareToken } = await caller.explore.share({
      conversationId: conversation.id,
    });
    expect(shareToken).toMatch(/^[0-9a-f]{32}$/);

    await caller.explore.revokeShare({ conversationId: conversation.id });
    const after = await trpc.prisma.exploreConversation.findUniqueOrThrow({
      where: { id: conversation.id },
    });
    expect(after.shareToken).toBeNull();
  });

  test("losing allowlisted membership revokes access to existing conversations", async () => {
    const caller = trpc.authedCaller(LOSER);
    await trpc.prisma.exploreConversation.create({
      data: {
        userId: testScoutUserId(LOSER),
        title: "Mine",
        messages: {
          create: { role: "user", content: "Which champion?" },
        },
      },
    });
    expect(await caller.explore.list()).toHaveLength(1);

    // The allowlist is re-checked per request rather than at creation time.
    trpc.setMembership([{ guildId: OTHER_GUILD, asAdmin: false }]);
    await expect(caller.explore.list()).rejects.toThrow(/limited to a few/i);
  });
});
