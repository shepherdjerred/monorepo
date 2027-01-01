import {
  parseCompetition,
  RiotMatchIdSchema,
  type LeaguePuuid,
  type Rank,
  type Region,
} from "@scout-for-lol/data";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { competitionWithSeasonInclude } from "#src/database/competition/include.ts";
import type { RankLookup } from "#src/league/competition/current-ranks.ts";
import { calculateStandings } from "#src/league/competition/leaderboard.ts";
import { createSnapshotsForAllParticipants } from "#src/league/competition/snapshots.ts";
import { saveMatchRankHistory } from "#src/league/model/rank-history.ts";
import {
  addCompetitionParticipantFixture,
  createCompetitionFixture,
  createCompetitionPlayerFixture,
  resetCompetitionFixtures,
} from "#src/testing/competition-fixtures.ts";
import { holdTestClock } from "#src/testing/riot/test-clock.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testPuuid } from "#src/testing/test-ids.ts";

const { prisma: db } = createTestDatabase("highest-rank-resets");

function rank(tier: Rank["tier"], division: Rank["division"]): Rank {
  return { tier, division, lp: 40, wins: 10, losses: 10 };
}
const EMERALD = rank("emerald", 2);
const IRON = rank("iron", 4);

/** What Riot answers now; an account it is not told of fails. */
const riot = new Map<LeaguePuuid, Rank | "unranked">();
const lookUp: RankLookup = async ({ accounts }) => {
  const byAccount = accounts.flatMap(({ puuid }) => {
    const answer = riot.get(puuid);
    if (answer === undefined) return [];
    return [{ puuid, ranks: answer === "unranked" ? {} : { solo: answer } }];
  });
  return { byAccount, complete: byAccount.length === accounts.length };
};

let nextMatch = 9_200_000_000;
async function played(
  puuid: LeaguePuuid,
  at: string,
  ranks: { before?: Rank; after: Rank },
) {
  nextMatch += 1;
  const capturedAt = new Date(at);
  await saveMatchRankHistory({
    matchId: RiotMatchIdSchema.parse(`NA1_${nextMatch.toString()}`),
    puuid,
    queueType: "solo",
    rankBefore: ranks.before,
    rankAfter: ranks.after,
    matchGameCreationTimestamp: capturedAt.getTime() - 1_800_000,
    matchGameEndTimestamp: capturedAt.getTime() - 60_000,
    capturedAt,
    prismaClient: db,
  });
}

async function seed(
  dates: { start: string; end: string },
  regions: Region[] = ["AMERICA_NORTH"],
) {
  holdTestClock(new Date("2026-12-01T00:00Z").getTime());
  const { id } = await createCompetitionFixture(db, {
    criteria: { type: "HIGHEST_RANK", queues: ["solo"], aggregation: "MAX" },
    startDate: new Date(dates.start),
    endDate: new Date(dates.end),
  });
  for (const region of regions) {
    const player = await createCompetitionPlayerFixture(db, {
      alias: region,
      puuid: testPuuid(region),
      region,
    });
    await addCompetitionParticipantFixture(db, id, player.id);
  }
  return id;
}

async function allStandingsAt(
  id: Awaited<ReturnType<typeof seed>>,
  at: string,
) {
  holdTestClock(new Date(at).getTime());
  const row = await db.competition.findUniqueOrThrow({
    where: { id },
    include: competitionWithSeasonInclude,
  });
  return await calculateStandings(db, parseCompetition(row), lookUp);
}

/** Each player and the tier the standings give them at a moment. */
async function standingsAt(id: Awaited<ReturnType<typeof seed>>, at: string) {
  const { entries } = await allStandingsAt(id, at);
  return entries.map(({ playerName, score }) => [playerName, score]);
}

const NORTH = testPuuid("AMERICA_NORTH");
const OCEANIA = testPuuid("OCEANIA");

beforeEach(async () => {
  vi.useRealTimers();
  riot.clear();
  await db.matchRankHistory.deleteMany();
  await resetCompetitionFixtures(db);
});
afterAll(async () => await db.$disconnect());

describe("a highest-rank competition on the ladder after a reset", () => {
  // North America closes at 07:59 UTC; a game that ends then is read later.
  test.each([
    ["weeks before the reset", "2026-12-30T00:00Z", "2027-01-08T00:00Z"],
    ["just after the close", "2027-01-07T08:20Z", "2027-01-15T00:00Z"],
    ["and starts that night", "2027-01-07T08:20Z", "2027-01-07T05:00Z"],
  ])(
    "does not score a first game on a final rank from %s",
    async (_name, lastRead, start) => {
      const id = await seed({ start, end: "2027-02-20T00:00Z" });
      await played(NORTH, lastRead, { after: EMERALD });
      await played(NORTH, "2027-01-20T00:00Z", {
        before: EMERALD,
        after: IRON,
      });
      expect(await standingsAt(id, "2027-01-21T00:00Z")).toEqual([
        ["AMERICA_NORTH", expect.objectContaining({ tier: "iron" })],
      ]);
    },
  );

  test("does not count a game from before its own start", async () => {
    // Oceania opened at 02:00, six hours before this one starts.
    const id = await seed(
      { start: "2027-01-07T08:00Z", end: "2027-02-20T00:00Z" },
      ["OCEANIA"],
    );
    await played(OCEANIA, "2027-01-07T05:00Z", { after: EMERALD });
    await played(OCEANIA, "2027-01-08T05:00Z", { after: IRON });
    expect(await standingsAt(id, "2027-01-09T00:00Z")).toEqual([
      ["OCEANIA", expect.objectContaining({ tier: "iron" })],
    ]);
  });

  test("counts each server from its opening when it starts in between", async () => {
    const id = await seed(
      { start: "2027-01-06T18:00Z", end: "2027-02-20T00:00Z" },
      ["AMERICA_NORTH", "OCEANIA"],
    );
    await played(NORTH, "2027-01-07T05:00Z", {
      before: EMERALD,
      after: EMERALD,
    });
    riot.set(NORTH, EMERALD);
    riot.set(OCEANIA, EMERALD);
    expect(await standingsAt(id, "2027-01-06T19:00Z")).toEqual([]);

    riot.set(OCEANIA, IRON);
    await played(OCEANIA, "2027-01-07T05:00Z", { after: IRON });
    expect(await standingsAt(id, "2027-01-07T06:00Z")).toEqual([
      ["OCEANIA", expect.objectContaining({ tier: "iron" })],
    ]);

    riot.set(NORTH, rank("bronze", 4));
    await played(NORTH, "2027-01-07T20:50Z", { after: rank("bronze", 4) });
    expect(await standingsAt(id, "2027-01-07T21:00Z")).toEqual([
      ["AMERICA_NORTH", expect.objectContaining({ tier: "bronze" })],
      ["OCEANIA", expect.objectContaining({ tier: "iron" })],
    ]);
  });
});

test("a rank held when the competition started counts without a reset", async () => {
  const id = await seed({
    start: "2026-12-10T00:00Z",
    end: "2026-12-30T00:00Z",
  });
  await played(NORTH, "2026-12-05T00:00Z", { after: EMERALD });
  await played(NORTH, "2026-12-12T00:00Z", { before: EMERALD, after: IRON });
  expect(await standingsAt(id, "2026-12-13T00:00Z")).toEqual([
    ["AMERICA_NORTH", expect.objectContaining({ tier: "emerald" })],
  ]);
});

/** Take a snapshot at a moment, and give back what was stored. */
async function snapshotAt(
  id: Awaited<ReturnType<typeof seed>>,
  snapshotType: "START" | "END",
  at: string,
): Promise<unknown> {
  holdTestClock(new Date(at).getTime());
  await createSnapshotsForAllParticipants(
    db,
    {
      competitionId: id,
      snapshotType,
      criteria: { type: "HIGHEST_RANK", queues: ["solo"], aggregation: "MAX" },
    },
    lookUp,
  );
  const { snapshotData } = await db.competitionSnapshot.findFirstOrThrow({
    where: { snapshotType },
  });
  return JSON.parse(snapshotData);
}

test("a rank from after a reset does not close a competition from before it", async () => {
  const id = await seed({
    start: "2026-12-10T00:00Z",
    end: "2027-01-06T07:59Z",
  });
  riot.set(NORTH, IRON);
  expect(await snapshotAt(id, "END", "2027-01-08T00:00Z")).toEqual({
    unrecorded: true,
  });
});

describe("a player without a recorded game", () => {
  const emerald = [
    "AMERICA_NORTH",
    expect.objectContaining({ tier: "emerald" }),
  ];

  test("keeps the rank they started with to the end of the last day", async () => {
    // The day ends at 23:59:59.999 in Los Angeles; ranked closes at 23:59:00.
    const id = await seed({
      start: "2026-12-20T08:00Z",
      end: "2027-01-07T07:59:59.999Z",
    });
    riot.set(NORTH, EMERALD);
    await snapshotAt(id, "START", "2026-12-20T08:05Z");
    riot.set(NORTH, IRON);
    expect(await snapshotAt(id, "END", "2027-01-07T08:05Z")).toEqual({});
    expect(await standingsAt(id, "2027-01-07T08:05Z")).toEqual([emerald]);
  });

  test("keeps it past the reset of a competition that goes on", async () => {
    const id = await seed({
      start: "2026-12-20T00:00Z",
      end: "2027-02-01T00:00Z",
    });
    riot.set(NORTH, EMERALD);
    await snapshotAt(id, "START", "2026-12-20T00:05Z");
    expect(await standingsAt(id, "2027-01-05T00:00Z")).toEqual([emerald]);
    riot.clear();
    expect(await standingsAt(id, "2027-01-08T00:00Z")).toEqual([emerald]);
    riot.set(NORTH, IRON);
    expect(await standingsAt(id, "2027-01-20T00:00Z")).toEqual([emerald]);
  });

  test.each(["2027-01-07T08:00Z", "2027-01-08T00:00Z"])(
    "is not given last year's rank in a new-season competition from %s",
    async (start) => {
      const id = await seed({ start, end: "2027-02-01T00:00Z" });
      const { id: playerId } = await db.player.findFirstOrThrow();
      await db.competitionSnapshot.create({
        data: {
          competitionId: id,
          playerId,
          snapshotType: "START",
          snapshotData: JSON.stringify({ solo: EMERALD }),
          snapshotTime: new Date(start),
        },
      });
      riot.set(NORTH, IRON);
      expect(await standingsAt(id, "2027-01-20T00:00Z")).toEqual([
        ["AMERICA_NORTH", expect.objectContaining({ tier: "iron" })],
      ]);
    },
  );
});

describe("while Riot still shows last season's ranks after its opening", () => {
  const HOUR = 3_600_000;
  // North America is due to open at 20:00Z on January 7.
  const DUE = Date.parse("2027-01-07T20:00Z");
  const NOT_PLACED = {
    entries: [],
    unrecorded: [{ playerId: expect.any(Number), playerName: "AMERICA_NORTH" }],
  };

  test.each([
    ["6 hours late", 6, "2027-01-07T05:00Z"],
    ["32 hours late", 32, "2027-01-07T05:00Z"],
    ["32 hours late, for one from after", 32, "2027-01-08T05:00Z"],
  ])("a new season does not count them, %s", async (_name, late, start) => {
    const id = await seed({ start, end: "2027-02-20T00:00Z" });
    await played(NORTH, "2026-12-30T00:00Z", { after: EMERALD });
    riot.set(NORTH, EMERALD);
    const opens = DUE + late * HOUR;
    for (let at = Date.parse(start) + HOUR; at < opens; at += HOUR) {
      expect(await allStandingsAt(id, new Date(at).toISOString())).toEqual(
        NOT_PLACED,
      );
    }
    riot.set(NORTH, IRON);
    await played(NORTH, new Date(opens + 3 * HOUR).toISOString(), {
      before: EMERALD,
      after: IRON,
    });
    expect(
      await standingsAt(id, new Date(opens + 4 * HOUR).toISOString()),
    ).toEqual([["AMERICA_NORTH", expect.objectContaining({ tier: "iron" })]]);
  });

  test.each([
    ["6 hours late", "2027-01-07T23:00Z"],
    ["32 hours late", "2027-01-08T23:00Z"],
  ])("one that ends before Riot opens, %s, keeps none", async (_name, end) => {
    const id = await seed({ start: "2027-01-07T05:00Z", end });
    riot.set(NORTH, EMERALD);
    const checked = new Date(Date.parse(end) + 300_000).toISOString();
    expect(await snapshotAt(id, "END", checked)).toEqual({});
    expect(await allStandingsAt(id, checked)).toEqual(NOT_PLACED);
  });

  test("one from last season still counts the rank they hold", async () => {
    const id = await seed({
      start: "2026-12-20T00:00Z",
      end: "2027-02-20T00:00Z",
    });
    riot.set(NORTH, EMERALD);
    expect(await standingsAt(id, "2027-01-07T22:00Z")).toEqual([
      ["AMERICA_NORTH", expect.objectContaining({ tier: "emerald" })],
    ]);
  });
});

describe("players a running competition has no score for", () => {
  test("are listed apart when Riot says they are unranked", async () => {
    const id = await seed(
      { start: "2027-01-08T00:00Z", end: "2027-02-20T00:00Z" },
      ["AMERICA_NORTH", "OCEANIA", "KOREA"],
    );
    riot.set(NORTH, IRON);
    riot.set(testPuuid("KOREA"), "unranked");
    const { entries, unrecorded } = await allStandingsAt(
      id,
      "2027-01-10T00:00Z",
    );
    expect(entries.map(({ playerName }) => playerName)).toEqual([
      "AMERICA_NORTH",
    ]);
    // Riot did not answer for Oceania, so nobody can say it has no rank.
    expect(unrecorded).toEqual([
      { playerId: expect.any(Number), playerName: "KOREA" },
    ]);
  });

  test("are left out once they have left", async () => {
    const id = await seed({
      start: "2027-01-08T00:00Z",
      end: "2027-02-20T00:00Z",
    });
    riot.set(NORTH, "unranked");
    await db.competitionParticipant.updateMany({ data: { status: "LEFT" } });
    expect(await allStandingsAt(id, "2027-01-10T00:00Z")).toEqual({
      entries: [],
      unrecorded: [],
    });
  });
});
