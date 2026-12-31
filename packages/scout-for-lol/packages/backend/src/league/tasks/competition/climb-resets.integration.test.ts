import {
  LeaguePuuidSchema,
  RiotMatchIdSchema,
  type CachedLeaderboard,
  type LeaguePuuid,
  type Rank,
  type Region,
} from "@scout-for-lol/data";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { RankLookup } from "#src/league/competition/current-ranks.ts";
import { saveMatchRankHistory } from "#src/league/model/rank-history.ts";
import {
  climbsStoppedByReset,
  settleClimbStarts,
} from "#src/league/tasks/competition/climb-resets.ts";
import {
  handleCompetitionEnds,
  handleCompetitionStarts,
} from "#src/league/tasks/competition/lifecycle.ts";
import {
  addCompetitionParticipantFixture,
  createCompetitionFixture,
  createCompetitionPlayerFixture,
  resetCompetitionFixtures,
} from "#src/testing/competition-fixtures.ts";
import { holdTestClock } from "#src/testing/riot/test-clock.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testPuuid } from "#src/testing/test-ids.ts";

const { prisma: db } = createTestDatabase("climb-resets");

const EARLY_END =
  "Riot reset ranks on January 7, so this climb ended early. These are the standings from just before the reset.";

function rank(
  tier: Rank["tier"],
  division: Rank["division"],
  lp: number,
  games = 60,
): Rank {
  return { tier, division, lp, wins: games, losses: 40 };
}

/** What Riot answers now, by account; an account it is not told of fails. */
const riot = new Map<LeaguePuuid, Rank | "unranked">();
const lookUp: RankLookup = async (player) => {
  const byAccount = player.accounts.flatMap(({ puuid }) => {
    const answer = riot.get(LeaguePuuidSchema.parse(puuid));
    if (answer === undefined) return [];
    return [{ puuid, ranks: answer === "unranked" ? {} : { solo: answer } }];
  });
  return { byAccount, complete: byAccount.length === player.accounts.length };
};

/** The final standings recorded, as they would be in storage. */
const saved: CachedLeaderboard[] = [];

let nextMatch = 9_100_000_000;

/** A ranked game Scout recorded, and the rank Riot gave straight after it. */
async function played(puuid: LeaguePuuid, at: string, after: Rank) {
  nextMatch += 1;
  const capturedAt = new Date(at);
  await saveMatchRankHistory({
    matchId: RiotMatchIdSchema.parse(`NA1_${nextMatch.toString()}`),
    puuid,
    queueType: "solo",
    rankBefore: undefined,
    rankAfter: after,
    matchGameCreationTimestamp: capturedAt.getTime() - 1_800_000,
    matchGameEndTimestamp: capturedAt.getTime() - 60_000,
    capturedAt,
    prismaClient: db,
  });
}

async function seedClimb(
  dates: { start: string; end: string },
  players: { alias: string; region: Region }[],
) {
  const competition = await createCompetitionFixture(db, {
    criteria: { type: "MOST_RANK_CLIMB", queues: ["solo"], aggregation: "MAX" },
    startDate: new Date(dates.start),
    endDate: new Date(dates.end),
  });
  const puuids: LeaguePuuid[] = [];
  for (const { alias, region } of players) {
    const puuid = testPuuid(`climb-reset-${alias}`);
    const player = await createCompetitionPlayerFixture(db, {
      alias,
      puuid,
      region,
    });
    await addCompetitionParticipantFixture(db, competition.id, player.id);
    puuids.push(puuid);
  }
  const [first, second] = puuids;
  if (first === undefined || second === undefined) {
    throw new Error("A climb here has two players");
  }
  return { id: competition.id, puuids: [first, second] as const };
}

/** A climb since December 20 between a player in each of two servers. */
async function seedStartedClimb(end: string) {
  const climb = await seedClimb({ start: "2026-12-20T00:00Z", end }, [
    { alias: "North", region: "AMERICA_NORTH" },
    { alias: "Oceania", region: "OCEANIA" },
  ]);
  const [north, oceania] = climb.puuids;
  riot.set(north, rank("gold", 4, 10));
  riot.set(oceania, rank("gold", 4, 0));
  await check("2026-12-20T00:05Z");
  await played(oceania, "2027-01-06T11:00Z", rank("gold", 3, 50, 70));
  riot.clear();
  return { id: climb.id, north, oceania };
}

/** One lifecycle check at a moment. */
async function check(at: string) {
  const now = new Date(at);
  holdTestClock(now.getTime());
  await handleCompetitionStarts(db, now, { lookUp });
  await settleClimbStarts(db, now, lookUp);
  await handleCompetitionEnds(db, now, {
    lookUp,
    saveStandings: async (standings) => {
      saved.push(standings);
    },
  });
}

async function finalPosts(): Promise<string[]> {
  const intents = await db.matchNotificationIntent.findMany();
  return intents
    .map(({ payload }) => payload ?? "")
    .filter((payload) => payload.includes("Competition Ended"));
}

async function startOf(puuid: LeaguePuuid): Promise<unknown> {
  const snapshot = await db.competitionSnapshot.findFirst({
    where: {
      snapshotType: "START",
      player: { accounts: { some: { puuid } } },
    },
  });
  return snapshot === null ? null : JSON.parse(snapshot.snapshotData);
}

beforeEach(async () => {
  vi.useRealTimers();
  riot.clear();
  saved.length = 0;
  await db.matchNotificationIntent.deleteMany();
  await db.scoutWorkflowStart.deleteMany();
  await db.matchRankHistory.deleteMany();
  await resetCompetitionFixtures(db);
});
afterAll(async () => await db.$disconnect());

describe("a climb that runs into the yearly rank reset", () => {
  test("ends once, after its last server closes, on each player's last rank before their own", async () => {
    const { id, north, oceania } = await seedStartedClimb("2027-01-31T00:00Z");
    await played(oceania, "2027-01-07T03:00Z", rank("bronze", 4, 0, 5));
    await played(north, "2027-01-07T07:00Z", rank("gold", 3, 10, 70));
    await played(north, "2027-01-07T20:30Z", rank("iron", 1, 0, 5));
    riot.clear();

    await check("2027-01-07T07:30Z");
    expect(await finalPosts()).toEqual([]);

    await check("2027-01-07T21:00Z");
    await check("2027-01-07T21:15Z");
    const [post, ...more] = await finalPosts();
    expect(more).toEqual([]);
    expect(post).toContain(EARLY_END);
    expect(saved).toMatchObject([
      {
        calculatedAt: "2027-01-07T21:00:00.000Z",
        entries: [{ score: 150 }, { score: 100 }],
      },
    ]);
    expect(post).toMatch(/Oceania\*\* - 150.*North\*\* - 100/su);
    expect(
      await db.competition.findUniqueOrThrow({ where: { id } }),
    ).toMatchObject({
      endDate: new Date("2027-01-07T07:59Z"),
      endProcessedAt: new Date("2027-01-07T21:00Z"),
    });
  });

  test("ends as planned when that comes before the last server closes", async () => {
    const { id, north } = await seedStartedClimb("2027-01-07T03:00Z");
    await played(north, "2027-01-07T02:00Z", rank("gold", 3, 10, 70));
    await played(north, "2027-01-07T04:00Z", rank("gold", 2, 10, 72));
    riot.clear();

    // Not checked until after North America's reset too.
    await check("2027-01-08T00:00Z");
    const [post] = await finalPosts();
    expect(post).not.toContain("Riot reset");
    expect(post).toMatch(/Oceania\*\* - 150.*North\*\* - 100/su);
    expect(
      await db.competition.findUniqueOrThrow({ where: { id } }),
    ).toMatchObject({ endDate: new Date("2027-01-07T03:00Z") });
  });

  test("gives nobody a starting rank from the next ladder", async () => {
    const { puuids } = await seedClimb(
      { start: "2026-12-20T00:00Z", end: "2027-01-31T00:00Z" },
      [
        { alias: "North", region: "AMERICA_NORTH" },
        { alias: "Oceania", region: "OCEANIA" },
      ],
    );
    const [north, oceania] = puuids;
    riot.set(north, "unranked");
    riot.set(oceania, "unranked");
    await check("2026-12-20T00:05Z");
    expect(await startOf(north)).toBeNull();

    riot.set(north, rank("gold", 4, 0, 5));
    await check("2026-12-28T00:00Z");
    expect(await startOf(north)).toBeNull();
    await played(north, "2026-12-28T01:00Z", rank("gold", 4, 0, 5));
    await check("2026-12-28T01:15Z");
    expect(await startOf(north)).toMatchObject({ solo: { tier: "gold" } });

    riot.set(oceania, rank("iron", 4, 0, 5));
    await played(oceania, "2027-01-07T05:00Z", rank("iron", 4, 0, 5));
    await check("2027-01-07T05:15Z");
    expect(await startOf(oceania)).toBeNull();
  });
});

describe("a climb that starts while servers change over", () => {
  test("takes each starting rank again once that player's server is open", async () => {
    const { puuids } = await seedClimb(
      { start: "2027-01-06T18:00Z", end: "2027-02-01T00:00Z" },
      [
        { alias: "North", region: "AMERICA_NORTH" },
        { alias: "Oceania", region: "OCEANIA" },
      ],
    );
    const [north, oceania] = puuids;
    riot.set(north, rank("gold", 1, 90));
    riot.set(oceania, "unranked");
    await check("2027-01-06T18:05Z");
    expect(
      await climbsStoppedByReset(db, new Date("2027-01-08T00:00Z")),
    ).toEqual([]);

    riot.set(north, rank("iron", 1, 0, 5));
    riot.set(oceania, rank("iron", 2, 0, 5));
    await check("2027-01-07T19:00Z");
    expect(await startOf(north)).toMatchObject({ solo: { tier: "gold" } });
    expect(await startOf(oceania)).toMatchObject({ solo: { tier: "iron" } });
    await check("2027-01-07T20:05Z");
    expect(await startOf(north)).toMatchObject({ solo: { tier: "iron" } });

    riot.set(north, rank("bronze", 4, 0, 30));
    riot.set(oceania, rank("bronze", 4, 0, 30));
    await check("2027-02-01T00:05Z");
    const [post] = await finalPosts();
    expect(post).not.toContain("Riot reset");
    expect(post).toMatch(/Oceania\*\* - 200.*North\*\* - 100/su);
  });
});

test("a reset of only Master and above stops those players and nobody else", async () => {
  const { puuids } = await seedClimb(
    { start: "2026-04-20T00:00Z", end: "2026-05-10T00:00Z" },
    [
      { alias: "Master", region: "AMERICA_NORTH" },
      { alias: "Gold", region: "AMERICA_NORTH" },
    ],
  );
  const [master, gold] = puuids;
  riot.set(master, rank("master", 1, 100));
  riot.set(gold, rank("gold", 4, 0));
  await check("2026-04-20T00:05Z");
  await played(master, "2026-04-28T00:00Z", rank("master", 1, 180, 70));
  riot.set(master, rank("master", 1, 20, 80));
  riot.set(gold, rank("gold", 1, 0, 90));

  await check("2026-05-10T00:05Z");
  const [post] = await finalPosts();
  expect(post).toMatch(
    /Gold\*\* - 300.*Master\*\* - 80 · Riot reset this player's rank on April 29\./su,
  );
  expect(post).not.toContain("ended early");
});
