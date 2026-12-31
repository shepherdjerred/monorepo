import type { CachedLeaderboard } from "@scout-for-lol/data";
import { compileScoutQl } from "@scout-for-lol/data/model/scoutql/parse/compile.ts";
import { afterAll, beforeEach, expect, test } from "vitest";
import { rankReportResult } from "#src/reports/rank-report.ts";
import {
  addCompetitionParticipantFixture,
  createCompetitionFixture,
  createCompetitionPlayerFixture,
  resetCompetitionFixtures,
} from "#src/testing/competition-fixtures.ts";
import { holdTestClock } from "#src/testing/riot/test-clock.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testAccountId, testPuuid } from "#src/testing/test-ids.ts";

const { prisma: db } = createTestDatabase("rank-report-ended");
const DISCORD_ID = testAccountId("4711");
const END = new Date("2027-01-07T07:59:00.000Z");
const PLAN = compileScoutQl(
  "SELECT player, MAX(score) AS lp FROM competition_rank WHERE competition_id = 1 GROUP BY player ORDER BY lp DESC",
);

beforeEach(async () => {
  holdTestClock(new Date("2027-01-08T00:00Z").getTime());
  await resetCompetitionFixtures(db);
});
afterAll(async () => await db.$disconnect());

/** A finished climb whose snapshots say 100 LP. */
async function endedClimb() {
  const competition = await createCompetitionFixture(db, {
    criteria: { type: "MOST_RANK_CLIMB", queues: ["solo"], aggregation: "MAX" },
    startDate: new Date("2026-12-20T00:00Z"),
    endDate: END,
  });
  const player = await createCompetitionPlayerFixture(db, {
    alias: "Climber",
    puuid: testPuuid("rank-report-ended"),
    discordId: DISCORD_ID,
  });
  await addCompetitionParticipantFixture(db, competition.id, player.id);
  for (const [snapshotType, division] of [
    ["START", 4],
    ["END", 3],
  ] as const) {
    await db.competitionSnapshot.create({
      data: {
        competitionId: competition.id,
        playerId: player.id,
        snapshotType,
        snapshotData: JSON.stringify({
          solo: { tier: "gold", division, lp: 0, wins: 60, losses: 40 },
        }),
        snapshotTime: snapshotType === "START" ? competition.createdTime : END,
      },
    });
  }
  return { competition, player };
}

/** The report, given the standings in storage as of a moment, which say 150. */
async function report(calculatedAt: Date) {
  const { competition, player } = await endedClimb();
  const recorded: CachedLeaderboard = {
    version: "v1",
    competitionId: competition.id,
    calculatedAt: calculatedAt.toISOString(),
    entries: [
      { playerId: player.id, playerName: "Climber", score: 150, rank: 1 },
    ],
  };
  const result = await rankReportResult({
    prisma: db,
    scope: { kind: "guild", serverId: competition.serverId },
    plan: PLAN,
    competitionId: competition.id,
    now: new Date(),
    loadRecorded: async () => recorded,
  });
  return result.rows;
}

test("a finished competition reports the standings recorded at its end", async () => {
  const rows = await report(new Date("2027-01-07T21:00Z"));
  expect(rows).toMatchObject([
    { label: "Climber", mentionIdentity: { discordId: DISCORD_ID } },
  ]);
  expect(JSON.stringify(rows)).toContain("150");
});

test("a daily copy from before the end is not the final standings", async () => {
  const rows = await report(new Date("2027-01-06T09:00Z"));
  expect(JSON.stringify(rows)).toContain("100");
  expect(JSON.stringify(rows)).not.toContain("150");
});
