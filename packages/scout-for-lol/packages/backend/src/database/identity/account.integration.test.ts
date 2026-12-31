import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { ScoutUserIdSchema } from "@scout-for-lol/data";
import { storeTestUser } from "#src/testing/accounts/stored-user.ts";
import {
  accountIdsByDiscordId,
  accountKeyOfDiscord,
  discordIdOf,
  ensureDiscordUser,
  findUserByDiscordId,
  playersLinkedTo,
  requireDiscordIdOfAccount,
} from "#src/database/identity/account.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import {
  testAccountId,
  testGuildId,
  testScoutUserId,
} from "#src/testing/test-ids.ts";

const { prisma } = createTestDatabase("identity-account");
const ANA = testAccountId("5101");
const BEN = testAccountId("5102");
const NEW_PROFILE = {
  create: { discordUsername: "created" },
  update: { discordUsername: "updated" },
};

/** The insert the previous release runs: it knows no `DiscordIdentity`. */
async function insertAsPreviousRelease(discordId: string): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO "User" ("discordId", "discordUsername", "analyticsUserId", "updatedAt")
    VALUES (${discordId}, 'previous-release', ${crypto.randomUUID()}, NOW())`;
}

beforeEach(async () => {
  await prisma.player.deleteMany();
  await prisma.user.deleteMany();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("ensureDiscordUser", () => {
  test("keys a new account by the Discord ID, so the previous release finds it", async () => {
    const user = await ensureDiscordUser(prisma, {
      discordId: ANA,
      ...NEW_PROFILE,
    });

    expect(user).toMatchObject({
      id: ANA,
      discordId: ANA,
      discordUsername: "created",
    });
  });

  test("a legacy account keeps its key", async () => {
    await insertAsPreviousRelease(ANA);
    await prisma.discordIdentity.create({
      data: { discordUserId: ANA, userId: ScoutUserIdSchema.parse(ANA) },
    });

    const user = await ensureDiscordUser(prisma, {
      discordId: ANA,
      ...NEW_PROFILE,
    });

    expect(user).toMatchObject({
      id: ANA,
      discordId: ANA,
      discordUsername: "updated",
    });
    expect(await prisma.user.count()).toBe(1);
  });

  test("adds the identity of an account the previous release made after the backfill", async () => {
    await insertAsPreviousRelease(ANA);

    const user = await ensureDiscordUser(prisma, {
      discordId: ANA,
      ...NEW_PROFILE,
    });

    expect(user).toMatchObject({ id: ANA, discordId: ANA });
    expect(await prisma.discordIdentity.findMany()).toMatchObject([
      { discordUserId: ANA, userId: ANA },
    ]);
    expect(await prisma.user.count()).toBe(1);
  });

  test("finds an account whose key is not the Discord ID", async () => {
    await storeTestUser(prisma, ANA, "linked");

    const user = await ensureDiscordUser(prisma, {
      discordId: ANA,
      create: NEW_PROFILE.create,
      update: {},
    });

    expect(user).toMatchObject({
      id: testScoutUserId(ANA),
      discordUsername: "linked",
    });
    expect(await prisma.user.count()).toBe(1);
  });

  test("simultaneous first sign-ins make one account", async () => {
    const users = await Promise.all(
      Array.from(
        { length: 8 },
        async () =>
          await ensureDiscordUser(prisma, { discordId: ANA, ...NEW_PROFILE }),
      ),
    );

    expect(new Set(users.map((user) => user.id))).toEqual(new Set([ANA]));
    expect(await prisma.user.count()).toBe(1);
  });
});

test("signing in races the previous release's own insert", async () => {
  const [user] = await Promise.all([
    ensureDiscordUser(prisma, { discordId: ANA, ...NEW_PROFILE }),
    // The previous release upserts, so it too settles on the row that is there.
    prisma.$executeRaw`
      INSERT INTO "User" ("discordId", "discordUsername", "analyticsUserId", "updatedAt")
      VALUES (${ANA}, 'previous-release', ${crypto.randomUUID()}, NOW())
      ON CONFLICT ("discordId") DO NOTHING`,
  ]);

  expect(user.id).toBe(ANA);
  expect(await prisma.user.count()).toBe(1);
  expect(await prisma.discordIdentity.count()).toBe(1);
});

test("deleting an account deletes its Discord identity", async () => {
  await storeTestUser(prisma, ANA);
  await prisma.user.deleteMany();

  expect(await prisma.discordIdentity.count()).toBe(0);
});

describe("Discord lookups", () => {
  test("resolve both ways for linked, unhealed and absent accounts", async () => {
    await storeTestUser(prisma, ANA, "ana");
    await insertAsPreviousRelease(BEN);
    const absent = testAccountId("5103");

    const accounts = await accountIdsByDiscordId(prisma, [ANA, BEN, absent]);
    expect([...accounts]).toEqual(
      expect.arrayContaining([
        [ANA, testScoutUserId(ANA)],
        [BEN, BEN],
      ]),
    );
    expect(accounts.size).toBe(2);
    expect(await findUserByDiscordId(prisma, absent)).toBeNull();
    expect(await accountKeyOfDiscord(prisma, ANA)).toBe(testScoutUserId(ANA));
    expect(await accountKeyOfDiscord(prisma, absent)).toBe(absent);
    expect(await requireDiscordIdOfAccount(prisma, testScoutUserId(ANA))).toBe(
      ANA,
    );
  });

  test("an account without Discord has no Discord ID", async () => {
    const row = await prisma.user.create({
      data: { id: testScoutUserId(ANA), discordUsername: "no-discord" },
    });

    expect(discordIdOf({ id: row.id, discordIdentity: null })).toBeNull();
    await expect(requireDiscordIdOfAccount(prisma, row.id)).rejects.toThrow(
      "no Discord ID",
    );
  });
});

test("someone without Discord is none of the unlinked players", async () => {
  await prisma.player.createMany({
    data: [null, ANA].map((discordId, index) => ({
      alias: `player-${index.toString()}`,
      discordId,
      serverId: testGuildId("5101"),
      creatorDiscordId: ANA,
      createdTime: new Date(),
      updatedTime: new Date(),
    })),
  });

  expect(await prisma.player.count({ where: playersLinkedTo(null) })).toBe(0);
  expect(await prisma.player.count({ where: playersLinkedTo(ANA) })).toBe(1);
});
