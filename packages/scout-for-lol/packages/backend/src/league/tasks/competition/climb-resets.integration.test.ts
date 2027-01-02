import {
  LeaguePuuidSchema,
  RiotMatchIdSchema,
  type CachedLeaderboard,
  type CompetitionId,
  type LeaguePuuid,
  type Rank,
  type Region,
} from "@scout-for-lol/data";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { getGuildCompetitionById } from "#src/database/competition/queries.ts";
import type { RankLookup } from "#src/league/competition/current-ranks.ts";
import { calculateStandings } from "#src/league/competition/leaderboard.ts";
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
import { testGuildId, testPuuid } from "#src/testing/test-ids.ts";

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

/** A climb that starts after Oceania's close and before North America's. */
async function seedClimbDuringChangeover() {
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
  return { north, oceania };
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
    const { north, oceania } = await seedClimbDuringChangeover();
    expect(
      await climbsStoppedByReset(db, new Date("2027-01-08T00:00Z")),
    ).toEqual([]);

    riot.set(north, rank("iron", 1, 0, 5));
    riot.set(oceania, rank("iron", 2, 0, 5));
    await played(oceania, "2027-01-07T06:00Z", rank("iron", 2, 0, 5));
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

  test("starts a player on the account they were placed on, first or not", async () => {
    const { north } = await seedClimbDuringChangeover();
    const other = testPuuid("climb-reset-north-other");
    const { id: _, ...account } = await db.account.findFirstOrThrow({
      where: { puuid: north },
    });
    await db.account.create({ data: { ...account, puuid: other } });

    riot.set(north, "unranked");
    riot.set(other, rank("iron", 1, 0, 5));
    // Nothing says yet that this is not last season's rank on that account.
    await check("2027-01-07T20:05Z");
    expect(await startOf(north)).toMatchObject({ solo: { tier: "gold" } });
    await played(other, "2027-01-07T21:00Z", rank("iron", 1, 0, 5));
    await check("2027-01-07T21:05Z");
    expect(await startOf(north)).toMatchObject({
      puuid: other,
      solo: { tier: "iron" },
    });
    riot.set(other, rank("bronze", 4, 0, 30));
    await check("2027-02-01T00:05Z");
    expect(saved[0]?.entries).toMatchObject([
      { playerName: "North", score: 100 },
    ]);
  });
});

/** Stores a starting rank as an older version would have, at a moment. */
async function storeStart(puuid: LeaguePuuid, at: string, start: Rank) {
  const participant = await db.competitionParticipant.findFirstOrThrow({
    where: { player: { accounts: { some: { puuid } } } },
  });
  await db.competitionSnapshot.create({
    data: {
      competitionId: participant.competitionId,
      playerId: participant.playerId,
      snapshotType: "START",
      snapshotData: JSON.stringify({ solo: start }),
      snapshotTime: new Date(at),
    },
  });
}

async function endedAt(): Promise<(Date | null)[]> {
  const rows = await db.competition.findMany();
  return rows.map(({ endProcessedAt }) => endProcessedAt);
}

describe("a climb between North American players alone", () => {
  const players: { alias: string; region: Region }[] = [
    { alias: "Active", region: "AMERICA_NORTH" },
    { alias: "Waiting", region: "AMERICA_NORTH" },
  ];

  test.each([
    ["just after the first server closes", "2027-01-06T12:59Z"],
    ["at midnight in New York", "2027-01-07T05:00Z"],
  ])("is on the new ladder when it starts %s", async (_name, start) => {
    const climb = await seedClimb({ start, end: "2027-02-01T00:00Z" }, players);
    const [active, waiting] = climb.puuids;
    riot.set(active, rank("gold", 4, 0));
    riot.set(waiting, rank("gold", 4, 0));
    await check("2027-01-07T05:05Z");
    await played(active, "2027-01-07T07:00Z", rank("gold", 3, 0, 65));

    riot.set(active, "unranked");
    riot.set(waiting, "unranked");
    await check("2027-01-07T09:00Z");
    await check("2027-01-07T20:05Z");
    expect(await finalPosts()).toEqual([]);

    await played(active, "2027-01-09T00:00Z", rank("iron", 4, 0, 5));
    riot.set(active, rank("iron", 4, 0, 5));
    await check("2027-01-09T00:15Z");
    riot.set(active, rank("iron", 3, 20, 9));
    await check("2027-02-01T00:05Z");
    // Up 120 LP since being placed; the other one never was.
    expect(saved).toMatchObject([
      {
        entries: [{ playerName: "Active", score: 120 }],
        unrecorded: [{ playerName: "Waiting" }],
      },
    ]);
  });

  test("ends at the reset when it starts just before the first close", async () => {
    const start = "2027-01-06T12:58Z";
    const { puuids } = await seedClimb(
      { start, end: "2027-02-01T00:00Z" },
      players,
    );
    for (const puuid of puuids) riot.set(puuid, rank("gold", 4, 0));
    await check(start);
    await played(puuids[0], "2027-01-07T07:00Z", rank("gold", 4, 40, 62));
    await check("2027-01-07T08:00Z");
    expect(saved).toMatchObject([{ entries: [{ score: 40 }, { score: 0 }] }]);
    expect(await finalPosts()).toEqual([expect.stringContaining(EARLY_END)]);
  });
});

function minutesAfter(at: string, minutes: number): string {
  return new Date(Date.parse(at) + minutes * 60_000).toISOString();
}

/** Who the standings list now, and who they say has no rank yet. */
async function standingsNow(id: CompetitionId) {
  const competition = await getGuildCompetitionById(
    db,
    id,
    testGuildId("123456789012345678"),
  );
  if (competition === undefined) throw new Error("no competition");
  const { entries, unrecorded } = await calculateStandings(
    db,
    competition,
    lookUp,
  );
  return {
    scored: entries.map(({ playerName }) => playerName),
    waiting: unrecorded.map(({ playerName }) => playerName).toSorted(),
  };
}

describe("a new season's climb while Riot still shows last season's ranks", () => {
  const players: { alias: string; region: Region }[] = [
    { alias: "Active", region: "AMERICA_NORTH" },
    { alias: "Waiting", region: "AMERICA_NORTH" },
  ];
  const NOBODY_RANKED = { scored: [], waiting: ["Active", "Waiting"] };

  // North America is due to open at 20:00Z on January 7.
  test.each([
    ["on time", "2027-01-07T05:00Z", "2027-01-07T20:00Z"],
    ["some hours late", "2027-01-07T05:00Z", "2027-01-08T02:00Z"],
    ["a day late", "2027-01-07T05:00Z", "2027-01-08T20:00Z"],
    ["a day and some hours late", "2027-01-07T05:00Z", "2027-01-09T04:00Z"],
    ["late, for a climb from after", "2027-01-08T05:00Z", "2027-01-08T20:00Z"],
  ])("Riot opens %s", async (_name, start, opens) => {
    const climb = await seedClimb({ start, end: "2027-02-01T00:00Z" }, players);
    const [active, waiting] = climb.puuids;
    // Riot answers for only one of them as it starts, so only they have a
    // last-season rank stored to compare with.
    riot.set(active, rank("gold", 4, 0));
    await check(minutesAfter(start, 5));
    riot.set(waiting, rank("gold", 4, 0));

    for (
      let at = Date.parse(start) + 3_600_000;
      at < Date.parse(opens);
      at += 3_600_000
    ) {
      await check(new Date(at).toISOString());
      expect(await standingsNow(climb.id)).toEqual(NOBODY_RANKED);
    }
    riot.set(active, "unranked");
    riot.set(waiting, "unranked");
    await check(minutesAfter(opens, 5));
    expect(await standingsNow(climb.id)).toEqual(NOBODY_RANKED);

    const placed = rank("iron", 4, 0, 5);
    riot.set(active, { ...placed, losses: 0 });
    await played(active, minutesAfter(opens, 180), placed);
    await check(minutesAfter(opens, 185));
    expect(await startOf(active)).toMatchObject({ solo: { tier: "iron" } });
    expect(await standingsNow(climb.id)).toEqual({
      scored: ["Active"],
      waiting: ["Waiting"],
    });

    // Missing from an update is only for when Riot does not answer.
    riot.delete(waiting);
    expect(await standingsNow(climb.id)).toEqual({
      scored: ["Active"],
      waiting: [],
    });
  });
});

test("only someone Riot says is unplaced has no rank yet", async () => {
  const { id, puuids } = await seedClimb(
    { start: "2027-03-01T00:00Z", end: "2027-04-01T00:00Z" },
    [
      { alias: "North", region: "AMERICA_NORTH" },
      { alias: "Oceania", region: "OCEANIA" },
    ],
  );
  const [north, oceania] = puuids;
  const waitingNow = async () => {
    const { waiting } = await standingsNow(id);
    return waiting;
  };
  // Riot answers for neither, when it starts and now.
  await check("2027-03-01T00:05Z");
  expect(await waitingNow()).toEqual([]);

  // One is ranked: only their starting rank is still to be taken.
  riot.set(north, rank("gold", 4, 10));
  riot.set(oceania, "unranked");
  expect(await waitingNow()).toEqual(["Oceania"]);
});

describe("ranks Scout must not score a climb on", () => {
  test("a starting rank from the next ladder, whichever version took it", async () => {
    const { puuids } = await seedClimb(
      { start: "2026-12-20T00:00Z", end: "2027-01-31T00:00Z" },
      [
        { alias: "North", region: "AMERICA_NORTH" },
        { alias: "Oceania", region: "OCEANIA" },
      ],
    );
    const [north, oceania] = puuids;
    riot.set(north, rank("gold", 4, 10));
    riot.set(oceania, "unranked");
    await check("2026-12-20T00:05Z");
    await played(north, "2027-01-06T20:00Z", rank("gold", 4, 40, 62));
    await storeStart(oceania, "2027-01-07T05:00Z", rank("iron", 4, 0, 5));
    riot.set(oceania, rank("iron", 2, 0, 12));

    await check("2027-01-07T08:00Z");
    expect(saved).toMatchObject([{ entries: [{ score: 30 }] }]);
    expect(saved[0]?.entries).toHaveLength(1);
    const [post] = await finalPosts();
    expect(post).toContain("**Oceania** - No rank recorded");
  });

  test.each([
    // Ended by the reset, checked a minute after its last server closed.
    ["2027-01-31T00:00Z", "2027-01-07T08:00Z"],
    // Ended as planned, but both servers had closed when it was checked.
    ["2027-01-07T07:30Z", "2027-01-07T08:00Z"],
  ])(
    "Riot's answer once a server has closed, for a climb to %s",
    async (end, checkedAt) => {
      const { north, oceania } = await seedStartedClimb(end);
      await played(north, "2027-01-07T07:00Z", rank("gold", 3, 10, 70));
      // More games than before, so only the time can show it is the new ladder.
      riot.set(north, rank("diamond", 4, 0, 300));
      riot.set(oceania, rank("diamond", 4, 0, 300));
      await check(checkedAt);
      expect(saved).toMatchObject([
        { entries: [{ score: 150 }, { score: 100 }] },
      ]);
    },
  );

  test("today's rank, when a climb is ended long after its end", async () => {
    const { north, oceania } = await seedStartedClimb("2027-01-05T00:00Z");
    await played(north, "2027-01-04T20:00Z", rank("gold", 3, 10, 70));
    await played(oceania, "2027-01-04T21:00Z", rank("gold", 4, 20, 63));
    // A day later, with every server still open.
    riot.set(north, rank("diamond", 4, 0, 90));
    riot.set(oceania, rank("diamond", 4, 0, 90));
    await check("2027-01-06T00:00Z");
    expect(saved).toMatchObject([{ entries: [{ score: 100 }, { score: 20 }] }]);
  });
});

describe("a player Riot does not answer for at the end", () => {
  test("is scored on their last recorded rank inside the climb", async () => {
    const { north, oceania } = await seedStartedClimb("2027-01-05T00:00Z");
    await played(north, "2027-01-04T20:00Z", rank("platinum", 4, 10, 90));
    await played(north, "2027-01-05T00:02Z", rank("platinum", 3, 10, 91));
    riot.set(oceania, rank("gold", 4, 10, 62));
    await check("2027-01-05T00:05Z");
    expect(saved).toMatchObject([{ entries: [{ score: 400 }, { score: 10 }] }]);
  });

  test("holds the ending back until Riot answers, when none is recorded", async () => {
    const { north, oceania } = await seedStartedClimb("2027-01-05T00:00Z");
    riot.set(oceania, rank("gold", 4, 10, 62));
    await check("2027-01-05T00:05Z");
    expect(await endedAt()).toEqual([null]);
    expect(await finalPosts()).toEqual([]);

    riot.set(north, rank("gold", 4, 50, 65));
    await check("2027-01-05T00:20Z");
    expect(await endedAt()).toEqual([new Date("2027-01-05T00:20Z")]);
    expect(saved).toMatchObject([{ entries: [{ score: 40 }, { score: 10 }] }]);
    expect(saved[0]?.unrecorded).toBeUndefined();
  });

  test("is listed without a score once the wait is over", async () => {
    const { oceania } = await seedStartedClimb("2027-01-05T00:00Z");
    await played(oceania, "2027-01-04T21:00Z", rank("gold", 4, 20, 63));
    await check("2027-01-05T00:45Z");
    expect(await endedAt()).toEqual([null]);

    await check("2027-01-05T01:00Z");
    expect(saved).toMatchObject([
      {
        entries: [{ playerName: "Oceania", score: 20 }],
        unrecorded: [{ playerName: "North" }],
      },
    ]);
    const [post] = await finalPosts();
    expect(post).toMatch(/Oceania\*\* - 20.*North\*\* - No rank recorded/su);
  });

  test("does not cost the others the rank Riot gave for them", async () => {
    const { oceania } = await seedStartedClimb("2027-01-05T00:00Z");
    await db.matchRankHistory.deleteMany();
    riot.set(oceania, rank("gold", 4, 30, 62));
    await check("2027-01-05T00:05Z");
    // Games after the end do not count, even while the others are waited for.
    riot.set(oceania, rank("gold", 4, 80, 65));
    for (const minute of ["20", "35", "50"]) {
      await check(`2027-01-05T00:${minute}Z`);
    }
    expect(await endedAt()).toEqual([null]);

    await check("2027-01-05T01:05Z");
    expect(saved).toMatchObject([
      {
        entries: [{ playerName: "Oceania", score: 30 }],
        unrecorded: [{ playerName: "North" }],
      },
    ]);
    expect(saved[0]?.unrecorded).toHaveLength(1);
  });

  test("keeps its place in a highest-rank competition by the same rule", async () => {
    const competition = await createCompetitionFixture(db, {
      criteria: { type: "HIGHEST_RANK", queues: ["solo"], aggregation: "MAX" },
      startDate: new Date("2026-12-20T00:00Z"),
      endDate: new Date("2027-01-05T00:00Z"),
    });
    for (const alias of ["Silent", "Heard"]) {
      const player = await createCompetitionPlayerFixture(db, {
        alias,
        puuid: testPuuid(`climb-reset-${alias}`),
        region: "AMERICA_NORTH",
      });
      await addCompetitionParticipantFixture(db, competition.id, player.id);
    }
    await check("2026-12-20T00:05Z");
    riot.set(testPuuid("climb-reset-Heard"), rank("gold", 2, 0));
    await check("2027-01-05T00:05Z");
    expect(await endedAt()).toEqual([null]);
    riot.clear();
    await check("2027-01-05T01:05Z");
    expect(saved).toMatchObject([
      {
        entries: [{ playerName: "Heard", score: { tier: "gold" } }],
        unrecorded: [{ playerName: "Silent" }],
      },
    ]);
  });
});

test("a reset still ends a climb that is first checked after its planned end", async () => {
  const { north } = await seedStartedClimb("2027-01-09T00:00Z");
  await played(north, "2027-01-07T07:00Z", rank("gold", 3, 10, 70));
  await check("2027-01-09T09:00Z");
  const [post, ...more] = await finalPosts();
  expect(more).toEqual([]);
  expect(post).toContain(EARLY_END);
  // Two days after the last server closed, and still worth posting.
  expect(await db.matchNotificationIntent.findMany()).toContainEqual(
    expect.objectContaining({
      freshnessDeadline: new Date("2027-01-10T09:00Z"),
    }),
  );
});

test("a start is taken again until Riot stops showing the old ladder", async () => {
  const { north } = await seedClimbDuringChangeover();
  // Noon has passed in North America, and Riot is late.
  await check("2027-01-07T20:05Z");
  expect(await startOf(north)).toMatchObject({ solo: { tier: "gold" } });
  riot.set(north, rank("iron", 1, 0, 5));
  await check("2027-01-07T22:05Z");
  expect(await startOf(north)).toMatchObject({ solo: { tier: "iron" } });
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
