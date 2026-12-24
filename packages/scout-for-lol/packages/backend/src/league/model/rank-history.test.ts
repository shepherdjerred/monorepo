import { afterAll, beforeEach, describe, expect, test } from "vitest";
import {
  LeaguePuuidSchema,
  RiotMatchIdSchema,
  type Rank,
} from "@scout-for-lol/data";
import {
  captureOrReuseMatchRankHistory,
  getHighestRankForPuuidsInWindow,
  getHigherRank,
  saveMatchRankHistory,
} from "#src/league/model/rank-history.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testPuuid } from "#src/testing/test-ids.ts";

const { prisma: db } = createTestDatabase("rank-history-capture");
const PUUID = LeaguePuuidSchema.parse(testPuuid("rank-capture"));
const SILVER: Rank = {
  tier: "silver",
  division: 1,
  lp: 90,
  wins: 10,
  losses: 10,
};
const GOLD: Rank = { tier: "gold", division: 4, lp: 25, wins: 11, losses: 10 };
const PLATINUM: Rank = {
  tier: "platinum",
  division: 4,
  lp: 5,
  wins: 20,
  losses: 10,
};
const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 1, 1);

async function save(
  id: string,
  endedAt: number,
  ranks: { before?: Rank; after?: Rank },
) {
  await saveMatchRankHistory({
    matchId: RiotMatchIdSchema.parse(id),
    puuid: PUUID,
    queueType: "solo",
    rankBefore: ranks.before,
    rankAfter: ranks.after,
    matchGameCreationTimestamp: endedAt - 1000,
    matchGameEndTimestamp: endedAt,
    capturedAt: new Date(endedAt),
    prismaClient: db,
  });
}

function capture(id: string, endedAt: number, currentRank: Rank | undefined) {
  return captureOrReuseMatchRankHistory({
    matchId: RiotMatchIdSchema.parse(id),
    puuid: PUUID,
    queueType: "solo",
    currentRank,
    matchGameCreationTimestamp: endedAt - 1000,
    matchGameEndTimestamp: endedAt,
    prismaClient: db,
  });
}

beforeEach(async () => {
  await db.matchRankHistory.deleteMany({ where: { puuid: PUUID } });
});

afterAll(async () => {
  await db.$disconnect();
});

describe("captureOrReuseMatchRankHistory", () => {
  test("starts from the rank left by the previous match", async () => {
    await save("NA1_9300000001", START, { after: SILVER });

    await expect(capture("NA1_9300000002", START + DAY, GOLD)).resolves.toEqual(
      { before: SILVER, after: GOLD },
    );
  });

  test("keeps the first capture when another server prepares later", async () => {
    await capture("NA1_9300000003", START, SILVER);

    await expect(capture("NA1_9300000003", START, PLATINUM)).resolves.toEqual({
      before: undefined,
      after: SILVER,
    });
  });
});

function highest(puuids = [PUUID]) {
  return getHighestRankForPuuidsInWindow({
    prismaClient: db,
    puuids,
    queueType: "solo",
    startDate: new Date(START),
    endDate: new Date(START + 7 * DAY),
  });
}

describe("getHighestRankForPuuidsInWindow", () => {
  test("takes the best rank seen on either side of a match in the window", async () => {
    await save("NA1_9300000004", START + DAY, {
      before: GOLD,
      after: SILVER,
    });
    await save("NA1_9300000005", START + 30 * DAY, { after: PLATINUM });

    await expect(highest()).resolves.toEqual(GOLD);
  });

  test("has no answer without accounts or ranked games", async () => {
    await expect(highest([])).resolves.toBeUndefined();
    await expect(highest()).resolves.toBeUndefined();
  });
});

describe("getHigherRank", () => {
  test("picks the higher rank and ignores a missing side", () => {
    expect(getHigherRank(SILVER, GOLD)).toEqual(GOLD);
    expect(getHigherRank(GOLD, SILVER)).toEqual(GOLD);
    expect(getHigherRank(undefined, SILVER)).toEqual(SILVER);
    expect(getHigherRank(SILVER, undefined)).toEqual(SILVER);
    expect(getHigherRank(undefined, undefined)).toBeUndefined();
  });
});
