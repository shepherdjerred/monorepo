import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { RiotMatchIdSchema } from "@scout-for-lol/data";
import { puuidHash } from "#src/league/crawl/crawl-config.ts";
import { storeTestUser } from "#src/testing/accounts/stored-user.ts";
import {
  personalTestMatch,
  personalTestName,
  personalTestPlayer,
} from "#src/testing/personal/personal-match.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import {
  testAccountId,
  testPuuid,
  testScoutUserId,
} from "#src/testing/test-ids.ts";
import { decodePersonalMatch } from "./personal-match-document.ts";
import type {
  PersonalObject,
  PersonalObjectStore,
} from "./personal-object-store.ts";
import {
  savePersonalMatch,
  type PersonalClaim,
  type PersonalSaveResult,
} from "./personal-save.ts";

const { prisma } = createTestDatabase("personal-save");
const GAME = RiotMatchIdSchema.parse("EUW1_7100000001");
const NOW = new Date("2027-01-01T06:00:00.000Z");
const ANA = { puuid: personalTestPlayer(0), claimId: "ana-pass" };
const BEN = { puuid: personalTestPlayer(1), claimId: "ben-pass" };
const CY = 3;

/** The bucket, with a step to run while a file is being written. */
class MemoryObjects implements PersonalObjectStore {
  readonly files = new Map<string, Uint8Array>();
  duringPut: (() => Promise<void>) | undefined;

  async put(object: PersonalObject): Promise<void> {
    const during = this.duringPut;
    this.duringPut = undefined;
    await during?.();
    this.files.set(object.objectKey, object.bytes);
  }
}

let objects = new MemoryObjects();

async function startSaving(claim: PersonalClaim, discord: string) {
  const account = testAccountId(discord);
  await storeTestUser(prisma, account);
  await prisma.riotAccountPreference.create({
    data: {
      puuid: claim.puuid,
      ownerId: testScoutUserId(account),
      gameName: "Player",
      tagLine: "TEST",
      verifiedAt: NOW,
      tracking: {
        create: {
          enabled: true,
          enabledAt: NOW,
          answeredAt: NOW,
          nextCheckAt: NOW,
          claimId: claim.claimId,
          claimedUntil: NOW,
        },
      },
    },
  });
}

async function save(
  claim: PersonalClaim = ANA,
  minutes = 0,
): Promise<PersonalSaveResult> {
  return await savePersonalMatch({
    prisma,
    objects,
    claim,
    matchId: GAME,
    raw: await personalTestMatch(GAME),
    now: () => new Date(NOW.getTime() + minutes * 60_000),
  });
}

async function erase(seat: number): Promise<void> {
  await prisma.erasedPuuid.create({
    data: { puuidHash: puuidHash(personalTestPlayer(seat)) },
  });
}

async function listOf(claim: PersonalClaim): Promise<string[]> {
  const rows = await prisma.personalMatch.findMany({
    where: { puuid: claim.puuid },
  });
  return rows.map((row) => row.riotMatchId);
}

async function doomed(): Promise<string[]> {
  const rows = await prisma.personalObjectDeletion.findMany();
  return rows.map((row) => row.objectKey);
}

/** Every file is named by a row or by the deletion list, and a listed game opens. */
async function expectNothingLost(): Promise<void> {
  const rows = await prisma.personalMatchObject.findMany();
  const named = new Set([
    ...rows.map((row) => row.objectKey),
    ...(await doomed()),
  ]);
  for (const key of objects.files.keys()) expect(named.has(key)).toBe(true);
  for (const { riotMatchId } of await prisma.personalMatch.findMany()) {
    const row = rows.find((object) => object.riotMatchId === riotMatchId);
    expect(row?.storedAt).not.toBeNull();
    expect(objects.files.has(row?.objectKey ?? "")).toBe(true);
    expect(await doomed()).not.toContain(row?.objectKey);
  }
}

/** The saved file, as text. */
async function savedText(): Promise<string> {
  const row = await prisma.personalMatchObject.findUniqueOrThrow({
    where: { riotMatchId: GAME },
  });
  const bytes = objects.files.get(row.objectKey);
  if (bytes === undefined) throw new Error("The saved file is missing");
  return JSON.stringify(decodePersonalMatch(bytes));
}

beforeEach(async () => {
  await prisma.riotAccountPreference.deleteMany();
  await prisma.personalMatchObject.deleteMany();
  await prisma.personalObjectDeletion.deleteMany();
  await prisma.erasedPuuid.deleteMany();
  await prisma.user.deleteMany();
  objects = new MemoryObjects();
  await startSaving(ANA, "7201");
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("saving a game", () => {
  test("keeps one file, puts the game on the list and can be repeated", async () => {
    expect(await save()).toBe("saved");
    expect(await save()).toBe("saved");

    expect(await listOf(ANA)).toEqual([GAME]);
    expect(objects.files.size).toBe(1);
    expect(await doomed()).toEqual([]);
    const row = await prisma.personalMatchObject.findFirstOrThrow();
    expect(row.objectKey).toMatch(
      /^personal\/v1\/games\/[0-9a-f-]{36}-[0-9a-f]{64}\.json\.zst$/u,
    );
    expect(row.objectKey).toContain(row.digest);
    expect(row.participantHashes).toContain(puuidHash(ANA.puuid));
    const [line] = await prisma.personalMatch.findMany();
    const match = await personalTestMatch(GAME);
    expect(line?.gameEndAt.getTime()).toBe(match.info.gameEndTimestamp);
  });

  test("two people who played it share one file", async () => {
    await startSaving(BEN, "7202");
    expect(await save(ANA)).toBe("saved");
    expect(await save(BEN)).toBe("saved");
    expect(await listOf(BEN)).toEqual([GAME]);
    expect(objects.files.size).toBe(1);
  });

  test("the second of two saves at once waits for the next pass", async () => {
    await startSaving(BEN, "7202");
    objects.duringPut = async () => {
      expect(await save(BEN)).toBe("busy");
    };
    expect(await save(ANA)).toBe("saved");
    expect(await listOf(BEN)).toEqual([]);
    await expectNothingLost();
    expect(await save(BEN)).toBe("saved");
  });

  test("a game its account wasn't in is refused", async () => {
    const stranger = { puuid: testPuuid("stranger"), claimId: "other-pass" };
    await startSaving(stranger, "7204");
    await expect(save(stranger)).rejects.toThrow("riot_invalid");
    expect(await prisma.personalMatchObject.count()).toBe(0);
  });

  test("writes nothing that leads to a server", async () => {
    await save();
    const counts = await Promise.all([
      prisma.matchObservation.count(),
      prisma.matchEvidenceAdmission.count(),
      prisma.matchRankHistory.count(),
      prisma.account.count(),
      prisma.player.count(),
    ]);
    expect(counts).toEqual([0, 0, 0, 0, 0]);
  });
});

describe("a save that stops half way", () => {
  test("after a failed upload, the next pass saves the game", async () => {
    objects.duringPut = () => Promise.reject(new Error("bucket down"));
    await expect(save()).rejects.toThrow("bucket down");
    expect(await listOf(ANA)).toEqual([]);

    expect(await save(ANA, 1)).toBe("busy");
    expect(await save(ANA, 5)).toBe("saved");
    expect(await doomed()).toHaveLength(1);
    await expectNothingLost();
  });

  test("the hour before the sweep counts from the save that took over", async () => {
    objects.duringPut = () => Promise.reject(new Error("bucket down"));
    await expect(save()).rejects.toThrow("bucket down");
    objects.duringPut = () => Promise.reject(new Error("bucket down"));
    await expect(save(ANA, 59)).rejects.toThrow("bucket down");
    const row = await prisma.personalMatchObject.findFirstOrThrow();
    expect(row.saveStartedAt).toEqual(new Date(NOW.getTime() + 59 * 60_000));
  });
});

describe("a save that lost its claim lists nothing", () => {
  const WHERE = { where: { puuid: ANA.puuid } };
  const OFF = {
    enabled: false,
    claimId: null,
    claimedUntil: null,
    nextCheckAt: null,
  };

  test.each([
    [
      "switched off",
      async () => {
        await prisma.riotAccountTracking.update({ ...WHERE, data: OFF });
      },
    ],
    [
      "removed",
      async () => {
        await prisma.riotAccountPreference.delete(WHERE);
      },
    ],
    [
      "removed, then linked and turned on by someone else",
      async () => {
        await prisma.riotAccountPreference.delete(WHERE);
        await startSaving({ ...ANA, claimId: "the-next-owner" }, "7203");
      },
    ],
    [
      "claimed by a later pass",
      async () => {
        await prisma.riotAccountTracking.update({
          ...WHERE,
          data: { claimId: "a-later-pass" },
        });
      },
    ],
  ])("%s during the upload", async (_name, change) => {
    objects.duringPut = change;
    expect(await save()).toBe("claim_lost");
    expect(await listOf(ANA)).toEqual([]);
    await expectNothingLost();
  });

  test("before the upload, nothing is written", async () => {
    expect(await save({ ...ANA, claimId: "an-old-pass" })).toBe("claim_lost");
    expect(objects.files.size).toBe(0);
    expect(await prisma.personalMatchObject.count()).toBe(0);
  });
});

describe("erased players", () => {
  test("someone erased earlier is not in the file, nor findable by hash", async () => {
    await erase(CY);
    expect(await save()).toBe("saved");
    expect(await savedText()).not.toContain(personalTestName(CY));
    const row = await prisma.personalMatchObject.findFirstOrThrow();
    expect(row.participantHashes).not.toContain(
      puuidHash(personalTestPlayer(CY)),
    );
  });

  test("someone erased during the upload isn't either, and the first file is deleted", async () => {
    objects.duringPut = async () => {
      await erase(CY);
    };
    expect(await save()).toBe("saved");
    expect(await savedText()).not.toContain(personalTestName(CY));
    expect(objects.files.size).toBe(2);
    expect(await doomed()).toHaveLength(1);
    await expectNothingLost();
  });

  test("no row ever holds the hash of someone erased before it was added", async () => {
    // The save counts nobody erased and reads no names, and then CY is erased.
    await erase(CY);
    const count = vi
      .spyOn(prisma.erasedPuuid, "count")
      .mockResolvedValueOnce(0);
    const names = vi
      .spyOn(prisma.erasedPuuid, "findMany")
      .mockResolvedValueOnce([]);
    objects.duringPut = () => Promise.reject(new Error("stopped here"));
    await expect(save()).rejects.toThrow("stopped here");
    count.mockRestore();
    names.mockRestore();

    const row = await prisma.personalMatchObject.findFirstOrThrow();
    expect(row.participantHashes).not.toContain(
      puuidHash(personalTestPlayer(CY)),
    );
  });

  test("an account whose own player was erased saves nothing", async () => {
    await erase(0);
    expect(await save()).toBe("erased");
    expect(objects.files.size).toBe(0);
    expect(await prisma.personalMatchObject.count()).toBe(0);
  });
});
