import {
  DiscordAccountIdSchema,
  type DiscordAccountId,
} from "@scout-for-lol/domain/identity/discord.ts";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { createOfflineTrpcHarness } from "#src/testing/test-trpc-caller.ts";
import {
  testAccountId,
  testGuildId,
  testScoutUserId,
} from "#src/testing/test-ids.ts";

const trpc = await createOfflineTrpcHarness("install-attribution-router-test");

// Imported AFTER the harness so this module graph sees the harness's mocked
// prisma singleton — a static import would evaluate install-attribution.ts
// against the real database module before vi.doMock runs.
const { mintInstallAttributionToken } =
  await import("#src/analytics/install-attribution.ts");
const { resetInstallAttributionRateLimitForTests } =
  await import("#src/trpc/router/install-attribution.router.ts");

const SERVER_ID = testGuildId("760");
const ACTOR = testAccountId("838473329290374341");

async function seedInstall() {
  return trpc.prisma.guildInstall.create({
    data: {
      serverId: SERVER_ID,
      serverName: "Router fixture",
      ownerDiscordId: ACTOR,
      addedByDiscordId: ACTOR,
      memberCount: 10,
      installedAt: new Date(),
    },
  });
}

async function mintFor(discordId: DiscordAccountId) {
  return mintInstallAttributionToken(
    {
      userId: testScoutUserId(testAccountId(discordId)),
      surface: "onboarding_wizard",
    },
    { db: trpc.prisma },
  );
}

beforeEach(async () => {
  resetInstallAttributionRateLimitForTests();
  trpc.setMembership([{ guildId: SERVER_ID, asAdmin: true }]);
  await trpc.prisma.installAttributionToken.deleteMany();
  await trpc.prisma.guildInstall.deleteMany();
});

afterAll(async () => {
  await trpc.prisma.$disconnect();
});

describe("installAttribution.complete", () => {
  test("attributes a fresh install for the session user", async () => {
    await seedInstall();
    const token = await mintFor(
      DiscordAccountIdSchema.parse("838473329290374341"),
    );

    const result = await trpc
      .authedCaller(ACTOR)
      .installAttribution.complete({ state: token, guildId: SERVER_ID });

    expect(result).toEqual({
      outcome: "attributed",
      guildId: SERVER_ID,
      surface: "onboarding_wizard",
    });
    const install = await trpc.prisma.guildInstall.findUniqueOrThrow({
      where: { serverId: SERVER_ID },
    });
    expect(install.attributionSurface).toBe("onboarding_wizard");
  });

  test("returns invalid for a token minted for another user", async () => {
    await seedInstall();
    const token = await mintFor(
      DiscordAccountIdSchema.parse("836243441791312048"),
    );

    const result = await trpc
      .authedCaller(ACTOR)
      .installAttribution.complete({ state: token, guildId: SERVER_ID });

    expect(result).toEqual({ outcome: "invalid" });
  });

  test("returns invalid when the session cannot administer the guild", async () => {
    trpc.setMembership([]);
    await seedInstall();
    const token = await mintFor(
      DiscordAccountIdSchema.parse("838473329290374341"),
    );

    const result = await trpc
      .authedCaller(ACTOR)
      .installAttribution.complete({ state: token, guildId: SERVER_ID });

    expect(result).toEqual({ outcome: "invalid" });
    const tokenRow =
      await trpc.prisma.installAttributionToken.findUniqueOrThrow({
        where: { token },
      });
    expect(tokenRow.consumedAt).toBeNull();
  });

  test("rejects anonymous callers", async () => {
    const token = await mintFor(
      DiscordAccountIdSchema.parse("838473329290374341"),
    );

    await expect(
      trpc
        .anonCaller()
        .installAttribution.complete({ state: token, guildId: SERVER_ID }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  test("rate limits repeated calls per caller", async () => {
    const caller = trpc.authedCaller(ACTOR);
    const bogusState = "f".repeat(64);
    for (let i = 0; i < 10; i += 1) {
      await caller.installAttribution.complete({ state: bogusState });
    }

    await seedInstall();
    const token = await mintFor(
      DiscordAccountIdSchema.parse("838473329290374341"),
    );
    const limited = await caller.installAttribution.complete({
      state: token,
      guildId: SERVER_ID,
    });

    expect(limited).toEqual({ outcome: "invalid" });
  });

  test("accepts first-touch entry attribution metadata on complete", async () => {
    await seedInstall();
    const token = await mintFor(
      DiscordAccountIdSchema.parse("838473329290374341"),
    );

    const result = await trpc.authedCaller(ACTOR).installAttribution.complete({
      state: token,
      guildId: SERVER_ID,
      touch: {
        observedAt: Date.now(),
        entryReferrerDomain: "chatgpt.com",
        utmSource: "chatgpt",
        utmMedium: "referral",
        utmCampaign: "ai_discovery",
      },
    });

    expect(result).toEqual({
      outcome: "attributed",
      guildId: SERVER_ID,
      surface: "onboarding_wizard",
    });
  });
});
