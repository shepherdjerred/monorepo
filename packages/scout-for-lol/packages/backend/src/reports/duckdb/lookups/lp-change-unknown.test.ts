import { LeaguePuuidSchema, RiotMatchIdSchema } from "@scout-for-lol/data";
import { SCOUTQL_PRESETS } from "@scout-for-lol/data/model/scoutql/editor/presets.ts";
import { compileScoutQl } from "@scout-for-lol/data/model/scoutql/parse/compile.ts";
import {
  myWeekPreset,
  summarizeMyWeek,
} from "@scout-for-lol/data/model/scoutql/presets/my-week.ts";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { resolveLakeDir } from "#src/report-lake/paths.ts";
import { LP_CHANGE_COLUMN } from "#src/reports/duckdb/column-map.ts";
import { referencedColumnNames } from "#src/reports/duckdb/plan-budget.ts";
import {
  guildScope,
  ownAccountsScope,
  serversScope,
  type LakeQueryScope,
} from "#src/reports/duckdb/scope.ts";
import { executeReportQuery } from "#src/reports/query/query-engine.ts";
import {
  resetTestLake,
  writeTestLake,
} from "#src/testing/report-lake/test-report-lake.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testGuildId, testPuuid } from "#src/testing/test-ids.ts";

/**
 * A question about LP where no LP change is known: an ordinary answer without
 * LP, never a database error. Everyone is in this position after a rank reset.
 */

const { prisma } = createTestDatabase("lp-change-unknown-test");
const lakeDir = resolveLakeDir();
const SERVER = testGuildId("636363");
const NOBODY_FOLLOWED = testGuildId("646464");
const NOW = new Date(Date.UTC(2026, 9, 20, 12));
const PUUID = LeaguePuuidSchema.parse(testPuuid("lp-unknown-mira"));
const IDLE = LeaguePuuidSchema.parse(testPuuid("lp-unknown-idle"));
const GAMES = [1, 2].map((id) => ({
  matchId: RiotMatchIdSchema.parse(`NA1_${(8_200_000_000 + id).toString()}`),
  createdAt: new Date(NOW.getTime() - id * 3_600_000),
}));

/** What Explore writes for "how much LP did we gain in each game?" */
const EXPLORE_QUERY =
  "SELECT SUM(lp_change) AS lp FROM match_participants WHERE game_creation_at >= CURRENT_TIMESTAMP - INTERVAL 7 DAY GROUP BY match_id ORDER BY match_id ASC";

const LP_PRESETS = SCOUTQL_PRESETS.filter(({ query }) =>
  referencedColumnNames(compileScoutQl(query)).has(LP_CHANGE_COLUMN),
);

async function report(scope: LakeQueryScope, queryText: string) {
  const result = await executeReportQuery({
    prisma,
    scope,
    queryText,
    now: NOW,
  });
  return result.rows;
}

async function lpOf(scope: LakeQueryScope) {
  const rows = await report(scope, EXPLORE_QUERY);
  return rows.map((row) => row.values.map(({ value }) => value));
}

/** Ranks that give no change: the first one recorded, and a failed lookup. */
async function recordRanksWithoutChanges(): Promise<void> {
  const first = { tier: "gold", division: 4, lp: 20, wins: 9, losses: 9 };
  await prisma.matchRankHistory.createMany({
    data: GAMES.map(({ matchId, createdAt }, index) => ({
      matchId,
      puuid: PUUID,
      queueType: "solo",
      rankAfter: index === 0 ? JSON.stringify(first) : null,
      matchGameEndAt: createdAt,
      capturedAt: createdAt,
    })),
  });
}

beforeEach(async () => {
  await resetTestLake(lakeDir);
  await prisma.matchRankHistory.deleteMany();
  await writeTestLake(lakeDir, {
    serverId: SERVER,
    matchFacts: GAMES.map(({ matchId, createdAt }) => ({
      matchId,
      puuid: PUUID,
      playerId: 1,
      playerAlias: "Mira",
      riotIdGameName: "Mira",
      riotIdTagline: "NA1",
      queue: "solo",
      win: true,
      surrendered: false,
      kills: 1,
      deaths: 1,
      assists: 1,
      gameCreationAt: createdAt,
    })),
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

test("there are listed presets to check", () => {
  expect(LP_PRESETS.map(({ id }) => id)).toContain("who-climbed");
});

describe.each([
  { ranks: "no rank was recorded", recorded: false },
  { ranks: "no recorded rank gives a change", recorded: true },
])("when $ranks", ({ recorded }) => {
  beforeEach(async () => {
    if (recorded) await recordRanksWithoutChanges();
  });

  test.each(LP_PRESETS)("$title is empty", async ({ query }) => {
    expect(await report(guildScope(SERVER), query)).toEqual([]);
  });

  test("My week has the games and no LP", async () => {
    const own = ownAccountsScope([
      { puuid: PUUID, gameName: "Mira", tagLine: "NA1" },
    ]);
    for (const scope of [guildScope(SERVER), own]) {
      const rows = await report(scope, myWeekPreset("Mira#NA1").query);
      expect(summarizeMyWeek(rows)).toMatchObject({ games: 2, lpGained: null });
    }
  });

  test("Explore gets the games without LP", async () => {
    // One server alone is read as that server's own report.
    for (const scope of [
      guildScope(SERVER),
      serversScope([SERVER, NOBODY_FOLLOWED]),
    ]) {
      expect(await lpOf(scope)).toEqual([[null], [null]]);
    }
  });
});

describe("when nobody is followed", () => {
  test.each(LP_PRESETS)("$title is empty", async ({ query }) => {
    expect(await report(guildScope(NOBODY_FOLLOWED), query)).toEqual([]);
  });

  test("My week says it does not follow the person", async () => {
    await expect(
      report(guildScope(NOBODY_FOLLOWED), myWeekPreset("Mira#NA1").query),
    ).rejects.toThrow('"Mira#NA1" is not a player Scout follows here');
  });

  test("Explore gets no games", async () => {
    expect(await lpOf(guildScope(NOBODY_FOLLOWED))).toEqual([]);
    expect(
      await lpOf(serversScope([NOBODY_FOLLOWED, testGuildId("656565")])),
    ).toEqual([]);
    expect(
      await lpOf(
        ownAccountsScope([{ puuid: IDLE, gameName: "Idle", tagLine: "NA1" }]),
      ),
    ).toEqual([]);
  });
});
