import { describe, expect, test, afterAll, beforeEach, vi } from "vitest";
import {
  testGuildId,
  testAccountId,
  testPuuid,
} from "#src/testing/test-ids.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import type { DiscordGuildId } from "@scout-for-lol/data";
import type { ExtendedPrismaClient } from "#src/database/index.ts";

const sentryMocks = vi.hoisted(() => ({
  captureException: vi.fn(),
}));
vi.mock("@sentry/bun", async (original) => ({
  ...(await original()),
  captureException: sentryMocks.captureException,
}));

const { getAccountsWithState } =
  await import("#src/database/player-accounts.ts");
const { getLastProcessedMatch } =
  await import("#src/database/account-cursors.ts");
const { getChannelsSubscribedToPlayers } =
  await import("#src/database/subscribed-channels.ts");
const { isTransientDatabaseError } = await import("#src/database/index.ts");

const { prisma } = createTestDatabase("accounts-with-state-test");

const guildA = testGuildId("440000000000000001");
const guildB = testGuildId("550000000000000002");

async function seedPlayerWithAccount(
  db: ExtendedPrismaClient,
  serverId: DiscordGuildId,
  alias: string,
): Promise<void> {
  const now = new Date();
  const player = await db.player.create({
    data: {
      alias,
      discordId: testAccountId("700"),
      serverId,
      creatorDiscordId: testAccountId("701"),
      createdTime: now,
      updatedTime: now,
    },
  });
  await db.account.create({
    data: {
      puuid: testPuuid(`${alias}-${serverId}`),
      region: "AMERICA_NORTH",
      alias,
      playerId: player.id,
      serverId,
      creatorDiscordId: testAccountId("701"),
      createdTime: now,
      updatedTime: now,
    },
  });
}

beforeEach(async () => {
  sentryMocks.captureException.mockClear();
  await prisma.account.deleteMany();
  await prisma.player.deleteMany();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("getAccountsWithState - guild membership filter", () => {
  test("returns all accounts when no filter is provided", async () => {
    await seedPlayerWithAccount(prisma, guildA, "alpha");
    await seedPlayerWithAccount(prisma, guildB, "bravo");

    const accounts = await getAccountsWithState(prisma);
    expect(accounts).toHaveLength(2);
  });

  test("only returns accounts for guilds in the active set", async () => {
    await seedPlayerWithAccount(prisma, guildA, "alpha");
    await seedPlayerWithAccount(prisma, guildB, "bravo");

    const accounts = await getAccountsWithState(prisma, new Set([guildA]));
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.config.alias).toBe("alpha");
  });

  test("returns nothing when the active set excludes all guilds", async () => {
    await seedPlayerWithAccount(prisma, guildA, "alpha");

    const accounts = await getAccountsWithState(prisma, new Set([guildB]));
    expect(accounts).toHaveLength(0);
  });

  test("rethrows transient DNS errors without prematurely reporting to Sentry", async () => {
    const dnsError = Object.assign(
      new Error("getaddrinfo EAI_AGAIN scout-beta-postgresql"),
      { code: "EAI_AGAIN" },
    );
    const spy = vi
      .spyOn(prisma.player, "findMany")
      .mockRejectedValueOnce(dnsError);
    try {
      await expect(getAccountsWithState(prisma)).rejects.toBe(dnsError);
      expect(sentryMocks.captureException).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test("sibling database helpers skip Sentry on transient DB/DNS connectivity errors", async () => {
    const dnsError = Object.assign(
      new Error("getaddrinfo EAI_AGAIN scout-beta-postgresql"),
      { code: "EAI_AGAIN" },
    );
    const findFirstSpy = vi
      .spyOn(prisma.account, "findFirst")
      .mockRejectedValueOnce(dnsError);
    const findManySpy = vi
      .spyOn(prisma.account, "findMany")
      .mockRejectedValueOnce(dnsError);
    try {
      await expect(
        getLastProcessedMatch(testPuuid("dns-blip"), prisma),
      ).rejects.toBe(dnsError);
      await expect(
        getChannelsSubscribedToPlayers([testPuuid("dns-blip")], prisma),
      ).rejects.toBe(dnsError);
      expect(sentryMocks.captureException).not.toHaveBeenCalled();

      const bugError = new Error("Unexpected schema mismatch");
      findFirstSpy.mockRejectedValueOnce(bugError);
      await expect(
        getLastProcessedMatch(testPuuid("non-transient"), prisma),
      ).rejects.toBe(bugError);
      expect(sentryMocks.captureException).toHaveBeenCalledOnce();
    } finally {
      findFirstSpy.mockRestore();
      findManySpy.mockRestore();
    }
  });

  test("isTransientDatabaseError classifies DNS and Prisma connectivity codes", () => {
    expect(
      isTransientDatabaseError(
        Object.assign(new Error("dns retry"), { code: "EAI_AGAIN" }),
      ),
    ).toBe(true);
    expect(
      isTransientDatabaseError(
        Object.assign(new Error("host not found"), { code: "ENOTFOUND" }),
      ),
    ).toBe(true);
    expect(
      isTransientDatabaseError(
        new Error("wrapped", {
          cause: Object.assign(new Error("cannot reach db"), { code: "P1001" }),
        }),
      ),
    ).toBe(true);
    expect(isTransientDatabaseError(new Error("syntax error"))).toBe(false);
  });
});
