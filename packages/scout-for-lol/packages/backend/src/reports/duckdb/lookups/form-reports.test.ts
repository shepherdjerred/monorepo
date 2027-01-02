import { LeaguePuuidSchema, RiotMatchIdSchema } from "@scout-for-lol/data";
import { compileScoutQl } from "@scout-for-lol/data/model/scoutql/parse/compile.ts";
import { SCOUTQL_PRESETS } from "@scout-for-lol/data/model/scoutql/editor/presets.ts";
import { beforeEach, describe, expect, test } from "vitest";
import { resolveLakeDir } from "#src/report-lake/paths.ts";
import { compileScoutQlPlanQuery } from "#src/reports/duckdb/compile-plan.ts";
import type { LakeFiles } from "#src/reports/duckdb/lake.ts";
import type { PersonalLakeFiles } from "#src/reports/duckdb/lake/files.ts";
import {
  GLOBAL_SCOPE,
  guildScope,
  ownAccountsScope,
  serversScope,
  type LakeQueryScope,
} from "#src/reports/duckdb/scope.ts";
import { executeReportQuery } from "#src/reports/query/query-engine.ts";
import { TEST_LAKE_FILES } from "#src/testing/report-lake/test-lake-files.ts";
import type { TestLakeMatchFact } from "#src/testing/report-lake/rows.ts";
import {
  resetTestLake,
  writeTestLake,
} from "#src/testing/report-lake/test-report-lake.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testGuildId, testPuuid } from "#src/testing/test-ids.ts";

/** `win_streak`, `is_personal_best_kills` and the Highlights preset. */

const { prisma } = createTestDatabase("form-reports-test");
const lakeDir = resolveLakeDir();
const HOME = testGuildId("636363");
const AWAY = testGuildId("646464");
const NOW = new Date(Date.UTC(2026, 9, 20, 12));
const HOUR = 3_600_000;

const puuid = (name: string) =>
  LeaguePuuidSchema.parse(testPuuid(`form-${name}`));
const MIRA = { puuid: puuid("mira"), playerId: 1, playerAlias: "Mira" };
const MIRA_SECOND = { ...MIRA, puuid: puuid("mira-second") };
const OTTO = { puuid: puuid("otto"), playerId: 2, playerAlias: "Otto" };
const STRANGER = {
  puuid: puuid("stranger"),
  playerId: 9,
  playerAlias: "Stranger",
  accountServerIds: [],
};

type Game = Pick<TestLakeMatchFact, "puuid" | "playerId" | "playerAlias"> & {
  hoursAgo: number;
} & Partial<TestLakeMatchFact>;

const matchId = (game: number) =>
  RiotMatchIdSchema.parse(`NA1_${(8_200_000_000 + game).toString()}`);

/** Records the games; each is its own match, numbered from 1. */
async function play(games: readonly Game[]): Promise<void> {
  await writeTestLake(lakeDir, {
    serverId: HOME,
    matchFacts: games.map(({ hoursAgo, ...fact }, index) => ({
      matchId: matchId(index + 1),
      accountServerIds: [HOME, AWAY],
      queue: "solo",
      win: true,
      surrendered: false,
      kills: 1,
      deaths: 1,
      assists: 1,
      gameCreationAt: new Date(NOW.getTime() - hoursAgo * HOUR),
      ...fact,
    })),
  });
}

async function values(scope: LakeQueryScope, queryText: string) {
  const { rows } = await executeReportQuery({
    prisma,
    scope,
    queryText,
    now: NOW,
  });
  return rows.map((row) => [
    row.label,
    ...row.values.map((value) => value.value),
  ]);
}

const HIGHLIGHTS =
  SCOUTQL_PRESETS.find(({ id }) => id === "highlights")?.query ?? "";
const since = (days: number) =>
  `game_creation_at >= CURRENT_TIMESTAMP - INTERVAL ${days.toString()} DAY`;
const STREAKS = `SELECT MAX(win_streak) AS streak FROM match_participants WHERE ${since(30)} GROUP BY match_id ORDER BY match_id ASC`;
/** The newest three games, newest first. */
const BESTS = `SELECT COUNT(*) FILTER (WHERE is_personal_best_kills) AS bests FROM match_participants WHERE ${since(30)} GROUP BY match_id ORDER BY match_id DESC LIMIT 3`;
async function streaks(scope: LakeQueryScope, query = STREAKS) {
  const rows = await values(scope, query);
  return rows.map((row) => row[1]);
}

/** Enough earlier games for a best to count, each with these kills. */
const earlier = (kills: number, games = 20): Game[] =>
  Array.from({ length: games }, (_, game) => ({
    ...MIRA,
    hoursAgo: 400 - game,
    win: false,
    kills,
  }));

beforeEach(async () => {
  await resetTestLake(lakeDir);
});

describe("win_streak", () => {
  test("counts wins up to each game, and starts again after a loss", async () => {
    await play([
      { ...MIRA, hoursAgo: 60 },
      { ...MIRA, hoursAgo: 50 },
      { ...MIRA, hoursAgo: 40, win: false },
      { ...MIRA, hoursAgo: 30 },
      { ...OTTO, hoursAgo: 20 },
      { ...MIRA, hoursAgo: 10 },
    ]);
    expect(await streaks(guildScope(HOME))).toEqual([1, 2, 0, 1, 1, 2]);
  });

  test("joins a person's accounts and queues, and skips a remake", async () => {
    await play([
      { ...MIRA, hoursAgo: 60 },
      { ...MIRA_SECOND, hoursAgo: 50, queue: "aram" },
      { ...MIRA, hoursAgo: 40, win: false, earlySurrendered: true },
      { ...MIRA, hoursAgo: 30 },
    ]);
    expect(await streaks(guildScope(HOME))).toEqual([1, 2, null, 3]);
  });

  test("starts before the week, whatever else the query leaves out", async () => {
    await play([
      { ...MIRA, hoursAgo: 24 * 9, queue: "aram" },
      { ...MIRA, hoursAgo: 24 * 8 },
      { ...MIRA, hoursAgo: 24 * 2 },
    ]);
    expect(
      await values(
        guildScope(HOME),
        `SELECT MAX(win_streak) AS streak FROM match_participants WHERE queue = 'solo' AND ${since(7)} GROUP BY player`,
      ),
    ).toEqual([["Mira", 3]]);
  });
});

describe("is_personal_best_kills", () => {
  test("needs more kills than every earlier game", async () => {
    await play([
      ...earlier(8),
      { ...MIRA, hoursAgo: 30, kills: 8 },
      { ...MIRA_SECOND, hoursAgo: 20, kills: 12 },
      { ...MIRA, hoursAgo: 10, kills: 11 },
    ]);
    expect(await streaks(guildScope(HOME), BESTS)).toEqual([0, 1, 0]);
  });

  test("compares a game only with games of its mode", async () => {
    await play([
      ...earlier(8),
      { ...MIRA, hoursAgo: 40, kills: 30, queue: "aram" },
      // Past every Summoner's Rift game, though not past the ARAM one.
      { ...MIRA, hoursAgo: 30, kills: 9, queue: "flex" },
      // Enough games in all, but one of this mode.
      { ...MIRA, hoursAgo: 20, kills: 31, queue: "aram" },
    ]);
    expect(await streaks(guildScope(HOME), BESTS)).toEqual([0, 1, 0]);
  });

  test("never calls a custom game a best", async () => {
    await play([
      ...earlier(1).map((game) => ({ ...game, queue: "custom" as const })),
      { ...MIRA, hoursAgo: 20, kills: 9, queue: "custom" },
    ]);
    expect(await streaks(guildScope(HOME), BESTS)).toEqual([0, 0, 0]);
  });

  test("needs enough earlier games", async () => {
    await play([
      ...earlier(1, 19),
      { ...MIRA, hoursAgo: 20, kills: 9 },
      { ...MIRA, hoursAgo: 10, kills: 10 },
    ]);
    expect(await streaks(guildScope(HOME), BESTS)).toEqual([1, 0, 0]);
  });
});

const readsHistory = (queryText: string, files: LakeFiles = TEST_LAKE_FILES) =>
  compileScoutQlPlanQuery({
    plan: compileScoutQl(queryText),
    scope: guildScope(HOME),
    files,
    range: { start: new Date(0), end: NOW },
    limit: 10,
  })?.aggregateSql.includes("form_rows");

test("only a query that names them reads the history", () => {
  expect(readsHistory(STREAKS)).toBe(true);
  expect(readsHistory(STREAKS.replace("win_streak", "kills"))).toBe(false);
});

test("a history without the person's saved games is refused, not wrong", () => {
  const personal: PersonalLakeFiles = {
    paths: [],
    addTo: ({ tracked }) => tracked,
  };
  expect(() => readsHistory(STREAKS, { ...TEST_LAKE_FILES, personal })).toThrow(
    "must read their saved games first",
  );
});

test("another player's games never count, nor an account only another server follows", async () => {
  await play([
    ...earlier(5),
    { ...OTTO, hoursAgo: 70, win: false, kills: 30 },
    {
      ...MIRA_SECOND,
      playerId: 77,
      playerAlias: "Elsewhere",
      accountServerIds: [AWAY],
      hoursAgo: 60,
      kills: 30,
    },
    { ...MIRA, hoursAgo: 50, kills: 9 },
    { ...OTTO, hoursAgo: 45, win: false },
    { ...MIRA, hoursAgo: 40, kills: 10 },
  ]);
  const query = `SELECT MAX(win_streak) AS streak, COUNT(*) FILTER (WHERE is_personal_best_kills) AS bests FROM match_participants WHERE ${since(30)} AND player('Mira') GROUP BY player`;
  expect(await values(guildScope(HOME), query)).toEqual([["Mira", 2, 2]]);
});

describe("who these are available to", () => {
  const games: Game[] = [
    { ...MIRA, hoursAgo: 30 },
    { ...MIRA, hoursAgo: 20 },
    { ...STRANGER, hoursAgo: 10 },
  ];

  test("several servers, and someone's own accounts", async () => {
    await play(games);
    const query = `SELECT MAX(win_streak) AS streak FROM match_participants WHERE ${since(30)} GROUP BY player`;
    expect(await values(serversScope([HOME, AWAY]), query)).toEqual([
      ["Mira", 2],
    ]);
    const own = ownAccountsScope([
      { puuid: MIRA.puuid, gameName: "Mira", tagLine: "NA1" },
    ]);
    expect(await streaks(own, query)).toEqual([2]);
  });

  test.each(["win_streak > 1", "is_personal_best_kills"])(
    "%s is refused over every match",
    async (filter) => {
      await play(games);
      await expect(
        values(
          GLOBAL_SCOPE,
          `SELECT COUNT(*) AS games FROM match_participants WHERE ${filter} GROUP BY player`,
        ),
      ).rejects.toThrow(
        "only available for your own accounts and players in your servers.",
      );
    },
  );
});

test("Highlights lists this week's pentakills, streaks and bests", async () => {
  await play([
    ...earlier(5),
    { ...MIRA, hoursAgo: 30, kills: 14, largestMultiKill: 5 },
    { ...OTTO, hoursAgo: 200 },
    { ...OTTO, hoursAgo: 190 },
    { ...OTTO, hoursAgo: 9, kills: 6, queue: "aram" },
    // Nothing special: two wins in a row.
    {
      ...OTTO,
      puuid: puuid("iris"),
      playerId: 3,
      playerAlias: "Iris",
      hoursAgo: 8,
    },
    {
      ...OTTO,
      puuid: puuid("iris"),
      playerId: 3,
      playerAlias: "Iris",
      hoursAgo: 7,
    },
  ]);
  expect(await values(guildScope(HOME), HIGHLIGHTS)).toEqual([
    ["Mira", 1, 1, 1, 1, 14, "Summoner's Rift"],
    ["Otto", 1, 0, 3, 0, 6, "ARAM"],
  ]);
});

test("Highlights is empty for servers that follow nobody, and without games", async () => {
  const own = ownAccountsScope([
    { puuid: OTTO.puuid, gameName: "Otto", tagLine: "NA1" },
  ]);
  const nobody = testGuildId("656565");
  await play([{ ...MIRA, hoursAgo: 24 * 40 }]);
  for (const scope of [
    guildScope(HOME),
    guildScope(nobody),
    serversScope([nobody, testGuildId("666666")]),
    own,
  ]) {
    expect(await values(scope, HIGHLIGHTS)).toEqual([]);
  }
});
