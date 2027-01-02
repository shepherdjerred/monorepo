import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { RiotMatchIdSchema } from "@scout-for-lol/data";
import { storeTestUser } from "#src/testing/accounts/stored-user.ts";
import {
  MemoryPersonalObjects,
  personalTestMatch,
  personalTestPlayer,
} from "#src/testing/personal/personal-fixtures.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testAccountId, testScoutUserId } from "#src/testing/test-ids.ts";
import { checkPersonalStore } from "./personal-check.ts";
import { savePersonalMatch, type PersonalClaim } from "./personal-save.ts";
import { sweepPersonalGames } from "./personal-sweep.ts";

const { prisma } = createTestDatabase("personal-sweep");
const SAVED_AT = new Date("2027-01-01T06:00:00.000Z");
const ANA = { puuid: personalTestPlayer(0), claimId: "ana-pass" };
const BEN = { puuid: personalTestPlayer(1), claimId: "ben-pass" };
const TIMELINE = "personal/v1/timelines/one.json";

let objects = new MemoryPersonalObjects();

function game(number: number) {
  return RiotMatchIdSchema.parse(`EUW1_710000000${number.toString()}`);
}

function after(minutes: number): Date {
  return new Date(SAVED_AT.getTime() + minutes * 60_000);
}

async function startSaving(claim: PersonalClaim, discord: string) {
  const account = testAccountId(discord);
  await storeTestUser(prisma, account);
  await prisma.riotAccountPreference.create({
    data: {
      puuid: claim.puuid,
      ownerId: testScoutUserId(account),
      gameName: "Player",
      tagLine: "TEST",
      verifiedAt: SAVED_AT,
      tracking: {
        create: {
          enabled: true,
          enabledAt: SAVED_AT,
          answeredAt: SAVED_AT,
          claimId: claim.claimId,
          claimedUntil: SAVED_AT,
        },
      },
    },
  });
}

async function save(claim: PersonalClaim, number = 1, minutes = 0) {
  return await savePersonalMatch({
    prisma,
    objects,
    claim,
    matchId: game(number),
    raw: await personalTestMatch(game(number)),
    now: () => after(minutes),
  });
}

async function unlink(claim: PersonalClaim): Promise<void> {
  await prisma.riotAccountPreference.delete({ where: { puuid: claim.puuid } });
}

async function sweep(minutes: number, limit = 10) {
  return await sweepPersonalGames({
    prisma,
    objects,
    now: after(minutes),
    limit,
  });
}

async function check(minutes = 0) {
  return await checkPersonalStore({ prisma, objects, now: after(minutes) });
}

const NO_PROBLEMS = {
  trackingWithoutOwner: 0,
  filesWithoutName: 0,
  gamesWithoutFile: 0,
  neededFilesQueued: 0,
  timelinesKeptTooLong: 0,
};

beforeEach(async () => {
  await prisma.riotAccountPreference.deleteMany();
  await prisma.personalMatchObject.deleteMany();
  await prisma.personalObjectDeletion.deleteMany();
  await prisma.user.deleteMany();
  objects = new MemoryPersonalObjects();
  await startSaving(ANA, "7301");
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("the sweep", () => {
  test("deletes the files of an account that was removed, after an hour", async () => {
    await save(ANA);
    await unlink(ANA);

    expect(await sweep(59)).toMatchObject({ gamesDropped: 0 });
    expect(objects.files.size).toBe(1);
    expect(await sweep(61)).toEqual({
      gamesDropped: 1,
      requestsExpired: 0,
      filesDeleted: 0,
      more: false,
    });
    expect(await check()).toEqual(NO_PROBLEMS);
    expect(await sweep(64)).toMatchObject({ gamesDropped: 0, filesDeleted: 1 });
    expect(objects.files.size).toBe(0);
    expect(await prisma.personalMatchObject.count()).toBe(0);
    expect(await prisma.personalObjectDeletion.count()).toBe(0);
  });

  test("keeps a game until both people let go of it", async () => {
    await startSaving(BEN, "7302");
    await save(ANA);
    await save(BEN);
    await unlink(ANA);
    expect(await sweep(120)).toMatchObject({ gamesDropped: 0 });
    await unlink(BEN);
    expect(await sweep(120)).toMatchObject({ gamesDropped: 1 });
    expect(await sweep(123)).toMatchObject({ filesDeleted: 1 });
    expect(objects.files.size).toBe(0);
  });

  test("clears up a save that never finished", async () => {
    objects.duringPut = () => Promise.reject(new Error("bucket down"));
    await expect(save(ANA)).rejects.toThrow("bucket down");
    expect(await sweep(61)).toMatchObject({ gamesDropped: 1 });
    expect(await sweep(64)).toMatchObject({ filesDeleted: 1 });
    expect(await save(ANA)).toBe("saved");
  });

  test("keeps a replaced name while its upload may still arrive", async () => {
    // The upload never answers in time, and its file arrives later.
    objects.duringPut = () => Promise.reject(new Error("timed out"));
    await expect(save(ANA)).rejects.toThrow("timed out");
    const { objectKey } = await prisma.personalMatchObject.findFirstOrThrow();
    objects.duringPut = undefined;
    expect(await save(ANA, 1, 3)).toBe("saved");

    expect(await sweep(4)).toMatchObject({ filesDeleted: 0 });
    objects.files.set(objectKey, new Uint8Array());
    expect(await check()).toEqual(NO_PROBLEMS);
    expect(await sweep(6)).toMatchObject({ filesDeleted: 1 });
    expect(objects.files.size).toBe(1);
  });

  test("leaves a game that a second person is saving at that moment", async () => {
    await startSaving(BEN, "7302");
    await save(ANA);
    await unlink(ANA);
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT 1 FROM "PersonalMatchObject" WHERE "riotMatchId" = ${game(1)} FOR UPDATE`;
      await tx.personalMatch.create({
        data: {
          puuid: BEN.puuid,
          riotMatchId: game(1),
          gameEndAt: SAVED_AT,
          store: "personal",
        },
      });
      expect(await sweep(120)).toMatchObject({ gamesDropped: 0 });
    });
    expect(await sweep(120)).toMatchObject({ gamesDropped: 0 });
    expect(objects.files.size).toBe(1);
  });

  test("carries on after it stopped at a file", async () => {
    await save(ANA);
    await unlink(ANA);
    await sweep(120);
    objects.beforeDelete = () => Promise.reject(new Error("bucket down"));
    await expect(sweep(123)).rejects.toThrow("1 of 1 saved files");
    expect(await check()).toEqual(NO_PROBLEMS);

    objects.beforeDelete = undefined;
    expect(await sweep(126)).toMatchObject({ filesDeleted: 1 });
    expect(objects.files.size).toBe(0);
  });

  test("goes on past a file it can't delete, and then fails", async () => {
    for (const number of [1, 2, 3]) await save(ANA, number);
    await unlink(ANA);
    await sweep(120);
    const [stuck] = objects.files.keys();
    objects.beforeDelete = (key) =>
      key === stuck ? Promise.reject(new Error("denied")) : Promise.resolve();
    await expect(sweep(123)).rejects.toThrow("1 of 3 saved files");
    expect([...objects.files.keys()]).toEqual([stuck]);
    expect(await check()).toEqual(NO_PROBLEMS);
  });

  test("files it can't delete never stand in front of newer ones", async () => {
    for (const number of [1, 2, 3]) await save(ANA, number);
    await unlink(ANA);
    await sweep(120);
    const stuck = new Set([...objects.files.keys()].toSorted().slice(0, 2));
    objects.beforeDelete = (key) =>
      stuck.has(key) ? Promise.reject(new Error("denied")) : Promise.resolve();
    await expect(sweep(123, 2)).rejects.toThrow("2 of 2 saved files");
    expect(await sweep(124, 2)).toMatchObject({ filesDeleted: 1 });
    expect(new Set(objects.files.keys())).toEqual(stuck);
  });

  test("stops after a few failures in a row, so a dead bucket doesn't keep it", async () => {
    for (const number of [1, 2, 3, 4, 5, 6, 7]) await save(ANA, number);
    await unlink(ANA);
    await sweep(120);
    let tries = 0;
    objects.beforeDelete = () => {
      tries += 1;
      return Promise.reject(new Error("bucket down"));
    };
    await expect(sweep(123)).rejects.toThrow("5 of 7 saved files");
    expect(tries).toBe(5);
  });

  test("drops an unfinished file of a game now listed from the main store", async () => {
    objects.duringPut = () => Promise.reject(new Error("stopped"));
    await expect(save(ANA)).rejects.toThrow("stopped");
    await prisma.personalMatch.create({
      data: {
        puuid: ANA.puuid,
        riotMatchId: game(1),
        gameEndAt: SAVED_AT,
        store: "main",
      },
    });
    expect(await sweep(61)).toMatchObject({ gamesDropped: 1 });
    expect(await prisma.personalMatch.count()).toBe(1);
  });

  test("says when there is more to do", async () => {
    for (const number of [1, 2, 3]) await save(ANA, number);
    await unlink(ANA);
    expect(await sweep(120, 2)).toMatchObject({ gamesDropped: 2, more: true });
    expect(await sweep(120, 2)).toMatchObject({ gamesDropped: 1, more: false });
    expect(await sweep(123, 2)).toMatchObject({ filesDeleted: 2, more: true });
    expect(await sweep(123, 2)).toMatchObject({ filesDeleted: 1, more: false });
    expect(objects.files.size).toBe(0);
  });

  test("drops a page's request and its timeline file after a day", async () => {
    // The database queues the file by its own clock, so this uses the real time.
    const madeAt = Date.now();
    const sweepAt = async (minutes: number) =>
      await sweepPersonalGames({
        prisma,
        objects,
        now: new Date(madeAt + minutes * 60_000),
        limit: 10,
      });
    const { id } = await prisma.personalRequest.create({
      data: {
        puuid: ANA.puuid,
        kind: "timeline",
        riotMatchId: game(1),
        resultKey: TIMELINE,
        createdAt: new Date(madeAt - 23 * 60 * 60_000),
      },
    });
    objects.files.set(TIMELINE, new Uint8Array());
    expect(await sweepAt(0)).toMatchObject({ requestsExpired: 0 });

    await prisma.personalRequest.update({
      where: { id },
      data: { createdAt: new Date(madeAt - 25 * 60 * 60_000) },
    });
    expect(await sweepAt(0)).toMatchObject({
      requestsExpired: 1,
      filesDeleted: 0,
    });
    expect(await sweepAt(4)).toMatchObject({ filesDeleted: 1 });
    expect(objects.files.size).toBe(0);
  });

  test("never deletes a file that a row still needs", async () => {
    await save(ANA);
    const [objectKey = ""] = objects.files.keys();
    await prisma.personalObjectDeletion.create({
      data: { objectKey, createdAt: SAVED_AT },
    });
    expect(await sweep(120)).toMatchObject({ filesDeleted: 0 });
    expect(objects.files.size).toBe(1);
    expect(await check()).toEqual({ ...NO_PROBLEMS, neededFilesQueued: 1 });
  });
});

describe("the daily check", () => {
  test("finds nothing wrong with a saved game", async () => {
    await save(ANA);
    expect(await check()).toEqual(NO_PROBLEMS);
  });

  test("finds a file with no name, and an old timeline", async () => {
    await save(ANA);
    objects.files.set("personal/v1/games/lost.json.zst", new Uint8Array());
    objects.files.set(TIMELINE, new Uint8Array());
    objects.modified.set(TIMELINE, SAVED_AT);
    expect(await check(24 * 60)).toEqual({
      ...NO_PROBLEMS,
      filesWithoutName: 1,
    });
    expect(await check(26 * 60)).toEqual({
      ...NO_PROBLEMS,
      filesWithoutName: 1,
      timelinesKeptTooLong: 1,
    });
  });

  test("finds a saved game whose file is gone", async () => {
    await save(ANA);
    objects.files.clear();
    expect(await check()).toEqual({ ...NO_PROBLEMS, gamesWithoutFile: 1 });
  });

  test("finds tracking whose link has no owner", async () => {
    await prisma.$executeRaw`
      ALTER TABLE "RiotAccountPreference" DISABLE TRIGGER personal_tracking_needs_owner`;
    await prisma.riotAccountPreference.update({
      where: { puuid: ANA.puuid },
      data: { ownerId: null },
    });
    await prisma.$executeRaw`
      ALTER TABLE "RiotAccountPreference" ENABLE TRIGGER personal_tracking_needs_owner`;
    expect(await check()).toEqual({ ...NO_PROBLEMS, trackingWithoutOwner: 1 });
  });
});
