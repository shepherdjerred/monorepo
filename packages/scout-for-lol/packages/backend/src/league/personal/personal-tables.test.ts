import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { RiotMatchIdSchema } from "@scout-for-lol/data";
import { storeTestUser } from "#src/testing/accounts/stored-user.ts";
import {
  connectTestDatabase,
  createTestDatabase,
} from "#src/testing/test-database.ts";
import {
  testAccountId,
  testPuuid,
  testScoutUserId,
} from "#src/testing/test-ids.ts";

const { prisma, dbUrl } = createTestDatabase("personal-tables");
/** A second person's connection, for two things at the same moment. */
const other = connectTestDatabase(dbUrl);
const ANA = testAccountId("7101");
const BEN = testAccountId("7102");
const ANA_ID = testScoutUserId(ANA);
const BEN_ID = testScoutUserId(BEN);
const MAIN = testPuuid("personal-main");
const SECOND = testPuuid("personal-second");
const GAME = RiotMatchIdSchema.parse("EUW1_7100000001");
const NOW = new Date("2027-01-01T06:00:00.000Z");

/** Ana's linked account with saving on, one saved game and one open request. */
async function anaSavesGames(puuid = MAIN): Promise<void> {
  await prisma.riotAccountPreference.create({
    data: {
      puuid,
      ownerId: ANA_ID,
      gameName: "Ana",
      tagLine: "TEST",
      verifiedAt: NOW,
      tracking: {
        create: {
          enabled: true,
          enabledAt: NOW,
          answeredAt: NOW,
          nextCheckAt: NOW,
          claimId: "claim",
          claimedUntil: NOW,
          games: {
            create: { riotMatchId: GAME, gameEndAt: NOW, store: "personal" },
          },
          requests: { create: { kind: "check" } },
        },
      },
    },
  });
}

async function counts(puuid = MAIN) {
  const where = { where: { puuid } };
  return {
    links: await prisma.riotAccountPreference.count(where),
    tracking: await prisma.riotAccountTracking.count(where),
    games: await prisma.personalMatch.count(where),
    requests: await prisma.personalRequest.count(where),
  };
}

const ALL = { links: 1, tracking: 1, games: 1, requests: 1 };
const LINK_ONLY = { links: 1, tracking: 0, games: 0, requests: 0 };

beforeEach(async () => {
  await prisma.riotAccountPreference.deleteMany();
  await prisma.personalMatchObject.deleteMany();
  await prisma.personalObjectDeletion.deleteMany();
  await prisma.user.deleteMany();
  await storeTestUser(prisma, ANA);
  await storeTestUser(prisma, BEN);
});

afterAll(async () => {
  await other.$disconnect();
  await prisma.$disconnect();
});

describe("a link that loses its owner takes the saved games with it", () => {
  test("a deleted account leaves nothing for the next owner", async () => {
    await anaSavesGames();

    await prisma.$executeRaw`DELETE FROM "User" WHERE "discordId" = ${ANA_ID}`;
    expect(await counts()).toEqual(LINK_ONLY);

    await prisma.riotAccountPreference.update({
      where: { puuid: MAIN },
      data: { ownerId: BEN_ID },
    });
    expect(await counts()).toEqual(LINK_ONLY);
  });

  test("so does an owner cleared by hand, as an older release would", async () => {
    await anaSavesGames();
    await prisma.$executeRaw`
      UPDATE "RiotAccountPreference" SET "ownerDiscordId" = NULL WHERE "puuid" = ${MAIN}`;
    expect(await counts()).toEqual(LINK_ONLY);
  });

  test("a removed link leaves nothing", async () => {
    await anaSavesGames();
    await prisma.riotAccountPreference.delete({ where: { puuid: MAIN } });
    expect(await counts()).toEqual({
      links: 0,
      tracking: 0,
      games: 0,
      requests: 0,
    });
  });

  test("nobody else's games are touched", async () => {
    await anaSavesGames();
    await anaSavesGames(SECOND);
    await prisma.riotAccountPreference.update({
      where: { puuid: MAIN },
      data: { ownerId: null },
    });
    expect(await counts()).toEqual(LINK_ONLY);
    expect(await counts(SECOND)).toEqual(ALL);
  });

  test("the whole change rolls back together", async () => {
    await anaSavesGames();
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.riotAccountPreference.update({
          where: { puuid: MAIN },
          data: { ownerId: null },
        });
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    expect(await counts()).toEqual(ALL);
  });
});

/** Until another connection waits for a lock. */
async function someoneWaits(): Promise<void> {
  await vi.waitFor(async () => {
    expect(
      await prisma.$queryRaw`
        SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database()
          AND cardinality(pg_blocking_pids(pid)) > 0`,
    ).not.toEqual([]);
  });
}

async function benTakesOver(): Promise<void> {
  await prisma.riotAccountPreference.update({
    where: { puuid: MAIN },
    data: { ownerId: BEN_ID },
  });
}

describe("an account deleted while its owner turns saving on", () => {
  const TRACKING = { enabled: true, enabledAt: NOW, answeredAt: NOW };

  async function anaLinks(): Promise<void> {
    await prisma.riotAccountPreference.create({
      data: {
        puuid: MAIN,
        ownerId: ANA_ID,
        gameName: "Ana",
        tagLine: "TEST",
        verifiedAt: NOW,
      },
    });
  }

  test("saving first: the deletion waits, then takes the row", async () => {
    await anaLinks();
    let deletion: Promise<PromiseSettledResult<unknown>[]> = Promise.resolve(
      [],
    );
    await prisma.$transaction(async (tx) => {
      await tx.riotAccountTracking.create({
        data: { ...TRACKING, puuid: MAIN },
      });
      deletion = Promise.allSettled([
        other.$executeRaw`DELETE FROM "User" WHERE "discordId" = ${ANA_ID}`,
      ]);
      await Promise.race([deletion, someoneWaits()]);
    });
    expect(await deletion).toMatchObject([{ status: "fulfilled" }]);
    await benTakesOver();
    expect(await counts()).toEqual(LINK_ONLY);
  });

  test("the deletion first: saving is refused", async () => {
    await anaLinks();
    let saving: Promise<PromiseSettledResult<unknown>[]> = Promise.resolve([]);
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`DELETE FROM "User" WHERE "discordId" = ${ANA_ID}`;
      saving = Promise.allSettled([
        other.riotAccountTracking.create({
          data: { ...TRACKING, puuid: MAIN },
        }),
      ]);
      await Promise.race([saving, someoneWaits()]);
    });
    const [refused] = await saving;
    expect(refused).toMatchObject({
      status: "rejected",
      reason: { message: expect.stringContaining("link with an owner") },
    });
    await benTakesOver();
    expect(await counts()).toEqual(LINK_ONLY);
  });
});

describe("a timeline file", () => {
  const FILE = "personal/v1/timelines/a.json";

  test.each([
    [
      "the owner's account",
      async () => {
        await prisma.$executeRaw`DELETE FROM "User" WHERE "discordId" = ${ANA_ID}`;
      },
    ],
    [
      "the link",
      async () => {
        await prisma.riotAccountPreference.delete({ where: { puuid: MAIN } });
      },
    ],
    [
      "the request",
      async () => {
        await prisma.personalRequest.deleteMany();
      },
    ],
  ])("is queued for deletion with %s", async (_name, remove) => {
    await anaSavesGames();
    await prisma.personalRequest.create({
      data: {
        puuid: MAIN,
        kind: "timeline",
        riotMatchId: GAME,
        resultKey: FILE,
      },
    });
    await remove();
    const queued = await prisma.personalObjectDeletion.findMany();
    expect(queued.map((row) => row.objectKey)).toEqual([FILE]);
  });
});

describe("changes that keep the saved games", () => {
  test("moving the link straight to another owner, as combining does", async () => {
    await anaSavesGames();
    await prisma.riotAccountPreference.update({
      where: { puuid: MAIN },
      data: { ownerId: BEN_ID },
    });
    expect(await counts()).toEqual(ALL);
  });

  test("proving the same account again", async () => {
    await anaSavesGames();
    await prisma.riotAccountPreference.update({
      where: { puuid: MAIN },
      data: { ownerId: ANA_ID, gameName: "Ana renamed", verifiedAt: NOW },
    });
    expect(await counts()).toEqual(ALL);
  });
});

describe("what the database refuses", () => {
  const change = async (data: object) =>
    await prisma.riotAccountTracking.update({ where: { puuid: MAIN }, data });

  test.each([
    ["saving on for someone who wasn't asked", { answeredAt: null }, "enabled"],
    ["saving on without a start date", { enabledAt: null }, "enabled"],
    [
      "turning saving off while a pass holds the account",
      { enabled: false, nextCheckAt: null },
      "claim",
    ],
    [
      "a check scheduled while saving is off",
      { enabled: false, claimId: null, claimedUntil: null },
      "nextCheckAt",
    ],
    [
      "a check scheduled for someone who is away",
      { mode: "on_demand" },
      "nextCheckAt",
    ],
    ["a claim with no end", { claimedUntil: null }, "claim"],
    ["an unknown mode", { mode: "sometimes", nextCheckAt: null }, "mode"],
    ["an unknown import state", { importState: "stuck" }, "importState"],
    [
      "Riot's own error text",
      { lastError: `Riot 404 for ${MAIN}` },
      "lastError",
    ],
  ])("%s", async (_name, data, check) => {
    await anaSavesGames();
    await expect(change(data)).rejects.toThrow(
      `RiotAccountTracking_${check}_check`,
    );
  });

  test("turning saving off is allowed once the claim and the check are cleared", async () => {
    await anaSavesGames();
    await change({
      enabled: false,
      claimId: null,
      claimedUntil: null,
      nextCheckAt: null,
      lastError: "riot_404",
    });
    expect(await counts()).toEqual(ALL);
  });

  test("a game file outside the personal folder", async () => {
    const object = { digest: "d", participantHashes: ["hash"] };
    await expect(
      prisma.personalMatchObject.create({
        data: { ...object, riotMatchId: GAME, objectKey: "games/a.json" },
      }),
    ).rejects.toThrow("PersonalMatchObject_objectKey_check");
    await expect(
      prisma.personalObjectDeletion.create({ data: { objectKey: "games/a" } }),
    ).rejects.toThrow("PersonalObjectDeletion_objectKey_check");
  });

  test.each([
    ["no players", `'{}'`],
    ["a player with no hash", `ARRAY['hash', NULL]`],
    ["nothing at all", "NULL"],
  ])("a game file that names %s", async (_name, hashes) => {
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO "PersonalMatchObject" ("riotMatchId", "objectKey", "digest", "participantHashes")
         VALUES ('EUW1_1', 'personal/v1/games/a', 'd', ${hashes})`,
      ),
    ).rejects.toThrow("PersonalMatchObject_participantHashes_check");
  });

  test("a request for a game that isn't a timeline, and the reverse", async () => {
    await anaSavesGames();
    for (const data of [
      { kind: "check", riotMatchId: GAME },
      { kind: "timeline" },
    ]) {
      await expect(
        prisma.personalRequest.create({ data: { ...data, puuid: MAIN } }),
      ).rejects.toThrow("PersonalRequest_kind_check");
    }
  });
});
