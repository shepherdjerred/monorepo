import {
  LeaguePuuidSchema,
  RiotMatchIdSchema,
  type LeaguePuuid,
} from "@scout-for-lol/data";
import { SCOUTQL_PRESETS } from "@scout-for-lol/data/model/scoutql/editor/presets.ts";
import { compileScoutQl } from "@scout-for-lol/data/model/scoutql/parse/compile.ts";
import {
  myWeekPreset,
  summarizeMyWeek,
} from "@scout-for-lol/data/model/scoutql/presets/my-week.ts";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { resolveLakeDir } from "#src/report-lake/paths.ts";
import { rankChanges } from "#src/report-lake/rank-changes/rank-change-rows.ts";
import { rankChangesSource } from "#src/reports/duckdb/lookups/rank-changes-source.ts";
import { resolveLakeFiles } from "#src/reports/duckdb/lake.ts";
import {
  GLOBAL_SCOPE,
  guildScope,
  ownAccountsScope,
  serversScope,
  type LakeQueryScope,
} from "#src/reports/duckdb/scope.ts";
import { executeReportQuery } from "#src/reports/query/query-engine.ts";
import {
  loadServerPeople,
  peopleOfAccounts,
  type ServerPerson,
} from "#src/reports/server-people.ts";
import type { TestLakeMatchFact } from "#src/testing/report-lake/rows.ts";
import {
  resetTestLake,
  writeTestLake,
} from "#src/testing/report-lake/test-report-lake.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testGuildId, testPuuid } from "#src/testing/test-ids.ts";

/**
 * `lp_change` and the presets built on it, from PostgreSQL's rank records and
 * a real report lake to the rows a report shows.
 */

const { prisma } = createTestDatabase("lp-change-reports-test");
const lakeDir = resolveLakeDir();
const HOME = testGuildId("616161");
const AWAY = testGuildId("626262");
const HOUR = 3_600_000;
const NOW = new Date(Date.UTC(2026, 9, 20, 12));

const MIRA = account("mira");
const MIRA_SECOND = account("mira-second");
const OTTO = account("otto");
const AWAY_PLAYER = account("away-player");
const STRANGER = account("stranger");

function account(name: string): LeaguePuuid {
  return LeaguePuuidSchema.parse(testPuuid(`lp-reports-${name}`));
}

type Game = {
  id: number;
  puuid: LeaguePuuid;
  /** Hours before now that the game was created; it lasts half an hour. */
  hoursAgo: number;
  /** LP in Gold IV after the game, or none when no rank was recorded. */
  lp?: number;
} & Partial<TestLakeMatchFact>;

const PLAYERS = new Map([
  [MIRA, { playerId: 1, playerAlias: "Mira", accountServerIds: [HOME] }],
  [MIRA_SECOND, { playerId: 1, playerAlias: "Mira", accountServerIds: [HOME] }],
  [OTTO, { playerId: 2, playerAlias: "Otto", accountServerIds: [HOME, AWAY] }],
  [AWAY_PLAYER, { playerId: 3, playerAlias: "Away", accountServerIds: [AWAY] }],
  [STRANGER, { playerId: 9, playerAlias: "Stranger", accountServerIds: [] }],
]);

function matchId(id: number) {
  return RiotMatchIdSchema.parse(`NA1_${(8_100_000_000 + id).toString()}`);
}

/** Records the games in the lake, and the ranks after them in PostgreSQL. */
async function play(games: readonly Game[]): Promise<void> {
  await writeTestLake(lakeDir, {
    serverId: HOME,
    matchFacts: games.map(({ id, puuid, hoursAgo, lp: _lp, ...fact }) => {
      const player = PLAYERS.get(puuid);
      if (player === undefined) throw new Error("unknown test account");
      return {
        ...player,
        matchId: matchId(id),
        puuid,
        queue: "solo",
        win: true,
        surrendered: false,
        kills: 1,
        deaths: 1,
        assists: 1,
        gameCreationAt: new Date(NOW.getTime() - hoursAgo * HOUR),
        ...fact,
      };
    }),
  });
  await prisma.matchRankHistory.createMany({
    data: games.flatMap(({ id, puuid, hoursAgo, lp, queue }) => {
      if (lp === undefined) return [];
      const endedAt = new Date(NOW.getTime() - (hoursAgo - 0.5) * HOUR);
      return [
        {
          matchId: matchId(id),
          puuid,
          queueType: queue ?? "solo",
          rankAfter: JSON.stringify({
            tier: "gold",
            division: 4,
            lp,
            wins: 1000 - hoursAgo,
            losses: 0,
          }),
          matchGameEndAt: endedAt,
          capturedAt: endedAt,
        },
      ];
    }),
  });
}

/** What an account's whole history gives: match id to LP change. */
async function wholeHistoryChanges(
  puuids: readonly LeaguePuuid[],
): Promise<Map<string, number>> {
  const records = await prisma.matchRankHistory.findMany();
  return new Map(
    puuids
      .flatMap((puuid) =>
        rankChanges(records.filter((record) => record.puuid === puuid)),
      )
      .map(({ record, lpChange }) => [record.matchId, lpChange]),
  );
}

async function report(scope: LakeQueryScope, queryText: string) {
  const result = await executeReportQuery({
    prisma,
    scope,
    queryText,
    now: NOW,
  });
  return result.rows;
}

async function values(scope: LakeQueryScope, queryText: string) {
  const rows = await report(scope, queryText);
  return rows.map((row) => [
    row.label,
    ...row.values.map((value) => value.value),
  ]);
}

function preset(id: string): string {
  const found = SCOUTQL_PRESETS.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`no preset ${id}`);
  return found.query;
}

const EVERY_GAME =
  "SELECT SUM(lp_change) AS lp FROM match_participants WHERE game_creation_at >= CURRENT_TIMESTAMP - INTERVAL 30 DAY GROUP BY match_id ORDER BY match_id ASC";

beforeEach(async () => {
  await resetTestLake(lakeDir);
  await prisma.matchRankHistory.deleteMany();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Who climbed", () => {
  test("adds up each person's accounts, and leaves out other servers", async () => {
    await play([
      { id: 1, puuid: MIRA, hoursAgo: 200, lp: 10 },
      { id: 2, puuid: MIRA, hoursAgo: 40, lp: 32 },
      { id: 3, puuid: MIRA, hoursAgo: 20, lp: 50 },
      { id: 4, puuid: MIRA_SECOND, hoursAgo: 60, lp: 60 },
      { id: 5, puuid: MIRA_SECOND, hoursAgo: 30, lp: 45 },
      { id: 6, puuid: OTTO, hoursAgo: 190, lp: 40 },
      { id: 7, puuid: OTTO, hoursAgo: 10, lp: 22 },
      // A flex game is another ladder, and this one has no known change.
      { id: 8, puuid: OTTO, hoursAgo: 9, lp: 90, queue: "flex" },
      { id: 9, puuid: AWAY_PLAYER, hoursAgo: 190, lp: 0 },
      { id: 10, puuid: AWAY_PLAYER, hoursAgo: 8, lp: 90 },
    ]);
    // Mira: +22 and +18, then -15 on the other account. The first rank ever
    // recorded for that account has nothing to change from.
    expect(await values(guildScope(HOME), preset("who-climbed"))).toEqual([
      ["Mira", 25, 3],
      ["Otto", -18, 1],
    ]);
    expect(await values(guildScope(AWAY), preset("who-climbed"))).toEqual([
      ["Away", 90, 1],
      ["Otto", -18, 1],
    ]);
  });

  test("a person two servers follow counts once", async () => {
    await play([
      { id: 1, puuid: OTTO, hoursAgo: 20, lp: 10 },
      { id: 2, puuid: OTTO, hoursAgo: 10, lp: 31 },
    ]);
    expect(
      await values(serversScope([HOME, AWAY]), preset("who-climbed")),
    ).toEqual([["Otto", 21, 1]]);
  });
});

describe("where the changes come from", () => {
  const games: Game[] = [
    { id: 1, puuid: MIRA, hoursAgo: 100, lp: 10 },
    { id: 2, puuid: MIRA, hoursAgo: 90 },
    { id: 3, puuid: MIRA, hoursAgo: 80, lp: 70 },
    { id: 4, puuid: MIRA, hoursAgo: 70, lp: 55, queue: "flex" },
    { id: 5, puuid: OTTO, hoursAgo: 60, lp: 5 },
    { id: 6, puuid: OTTO, hoursAgo: 50, lp: 0 },
  ];

  test("a server's report gives every game the change its whole history gives", async () => {
    await play(games);
    const whole = await wholeHistoryChanges([MIRA, OTTO]);
    const expected = [
      [matchId(1), null],
      [matchId(2), null],
      [matchId(3), 60],
      [matchId(4), null],
      [matchId(5), null],
      [matchId(6), -5],
    ];
    expect(await values(guildScope(HOME), EVERY_GAME)).toEqual(expected);
    expect(
      games.map(({ id }) => [matchId(id), whole.get(matchId(id)) ?? null]),
    ).toEqual(expected);
  });

  test("a server's report counts a rank recorded a moment ago", async () => {
    await play(games);
    await prisma.matchRankHistory.updateMany({
      where: { matchId: matchId(6) },
      data: {
        rankAfter: JSON.stringify({
          tier: "gold",
          division: 4,
          lp: 27,
          wins: 990,
          losses: 0,
        }),
      },
    });
    const rows = await values(guildScope(HOME), EVERY_GAME);
    expect(rows.at(-1)).toEqual([matchId(6), 22]);
  });

  test("a global query is refused, wherever it names the column", async () => {
    await play(games);
    const uses = [
      EVERY_GAME,
      "SELECT COUNT(*) AS games FROM match_participants WHERE lp_change > 0 GROUP BY match_id",
      "SELECT COUNT(*) FILTER (WHERE lp_change > 0) AS gains FROM match_participants GROUP BY match_id",
    ];
    for (const use of uses) {
      await expect(report(GLOBAL_SCOPE, use)).rejects.toThrow(
        "LP changes are only available for your own accounts and players in your servers.",
      );
    }
  });

  test("only the scope's own accounts are ever read", async () => {
    await play([
      { id: 1, puuid: MIRA, hoursAgo: 90, lp: 10 },
      { id: 2, puuid: MIRA, hoursAgo: 80, lp: 30 },
      { id: 3, puuid: STRANGER, hoursAgo: 70, lp: 10 },
      { id: 4, puuid: STRANGER, hoursAgo: 60, lp: 90 },
      { id: 5, puuid: AWAY_PLAYER, hoursAgo: 70, lp: 10 },
      { id: 6, puuid: AWAY_PLAYER, hoursAgo: 60, lp: 90 },
    ]);
    const files = await resolveLakeFiles(lakeDir);
    const read = async (
      scope: LakeQueryScope,
      serverPeople?: readonly ServerPerson[],
    ) => {
      const source = await rankChangesSource({
        plan: compileScoutQl(EVERY_GAME),
        scope,
        files,
        serverPeople,
        range: { start: new Date(0) },
        prisma,
      });
      const bound = JSON.stringify(source?.params);
      return [MIRA, AWAY_PLAYER, STRANGER].filter((id) => bound.includes(id));
    };
    const own = [{ puuid: AWAY_PLAYER, riotId: "Away#NA1", person: 0 }];
    const people = await loadServerPeople(files.accountsParquet, [HOME, AWAY]);
    expect(await read(guildScope(HOME))).toEqual([MIRA]);
    expect(await read(serversScope([HOME, AWAY]), people)).toEqual([
      MIRA,
      AWAY_PLAYER,
    ]);
    expect(
      await read({ kind: "accounts", accounts: own }, peopleOfAccounts(own)),
    ).toEqual([AWAY_PLAYER]);
  });

  test("a question over too many rank records is refused", async () => {
    await play(games);
    const input = {
      plan: compileScoutQl(EVERY_GAME),
      scope: guildScope(HOME),
      files: await resolveLakeFiles(lakeDir),
      serverPeople: undefined,
      range: { start: new Date(0) },
      prisma,
    };
    await expect(
      rankChangesSource({ ...input, recordBudget: 4 }),
    ).rejects.toThrow("from 5 ranked games, over the 4");
    expect(
      await rankChangesSource({ ...input, recordBudget: 5 }),
    ).toBeDefined();
  });

  test("a report that does not name it reads no rank records", async () => {
    expect(
      await rankChangesSource({
        plan: compileScoutQl(preset("activity-leaders")),
        scope: guildScope(HOME),
        files: await resolveLakeFiles(lakeDir),
        serverPeople: undefined,
        range: { start: new Date(0) },
      }),
    ).toBeUndefined();
  });

  test("teammate groups have no LP of their own", async () => {
    await expect(
      values(
        guildScope(HOME),
        "SELECT SUM(lp_change) AS lp FROM player_groups WHERE game_creation_at >= CURRENT_TIMESTAMP - INTERVAL 30 DAY GROUP BY group(2)",
      ),
    ).rejects.toThrow("lp_change");
  });
});

const named = (name: string) => ({
  riotIdGameName: name,
  riotIdTagline: "NA1",
});

describe("My week", () => {
  test("covers every account of the person, before and after a rename", async () => {
    await play([
      { id: 1, puuid: MIRA, hoursAgo: 300, lp: 10, ...named("Old Mira") },
      {
        id: 2,
        puuid: MIRA,
        hoursAgo: 50,
        lp: 32,
        championId: 103,
        championName: "Ahri",
        ...named("New Mira"),
      },
      {
        id: 3,
        puuid: MIRA_SECOND,
        hoursAgo: 40,
        championId: 103,
        championName: "Ahri",
        ...named("Smurf"),
      },
      {
        id: 4,
        puuid: MIRA,
        hoursAgo: 30,
        lp: 20,
        win: false,
        championId: 99,
        championName: "Lux",
        ...named("New Mira"),
      },
      { id: 5, puuid: OTTO, hoursAgo: 20, ...named("Otto") },
      // Somebody nobody follows has since taken her old name.
      { id: 6, puuid: STRANGER, hoursAgo: 10, ...named("Old Mira") },
    ]);
    for (const name of ["Old Mira#NA1", "New Mira#NA1", "Smurf#NA1"]) {
      const rows = await report(guildScope(HOME), myWeekPreset(name).query);
      expect(summarizeMyWeek(rows)).toEqual({
        wins: 2,
        games: 3,
        lpGained: 10,
        bestChampion: "Ahri",
      });
    }
  });

  test("fails, rather than going empty, for someone the server does not follow", async () => {
    await play([
      { id: 1, puuid: MIRA, hoursAgo: 20, ...named("Mira") },
      { id: 2, puuid: AWAY_PLAYER, hoursAgo: 10, ...named("Away") },
      { id: 3, puuid: STRANGER, hoursAgo: 5, ...named("Passer") },
    ]);
    await expect(
      report(serversScope([HOME, AWAY]), myWeekPreset("Passer#NA1").query),
    ).rejects.toThrow('"Passer#NA1" is not a player Scout follows here');
    await expect(
      report(guildScope(HOME), myWeekPreset("Away#NA1").query),
    ).rejects.toThrow('"Away#NA1" is not a player Scout follows here');
    await expect(
      report(guildScope(HOME), myWeekPreset("Nobody#NA1").query),
    ).rejects.toThrow('No player matches "Nobody#NA1"');
  });
});

describe("someone who shares no server", () => {
  const own = ownAccountsScope([
    { puuid: MIRA, gameName: "Mira", tagLine: "NA1" },
    { puuid: MIRA_SECOND, gameName: "Smurf", tagLine: "NA1" },
  ]);

  beforeEach(async () => {
    await play([
      { id: 1, puuid: MIRA, hoursAgo: 90, lp: 10, ...named("Mira") },
      { id: 2, puuid: MIRA, hoursAgo: 80, lp: 32, ...named("Mira") },
      { id: 3, puuid: MIRA_SECOND, hoursAgo: 70, lp: 60, ...named("Smurf") },
      { id: 4, puuid: MIRA_SECOND, hoursAgo: 60, lp: 45, ...named("Smurf") },
      { id: 5, puuid: OTTO, hoursAgo: 50, lp: 10, ...named("Otto") },
      { id: 6, puuid: OTTO, hoursAgo: 40, lp: 90, ...named("Otto") },
      // Somebody nobody follows has played under the same Riot ID.
      { id: 7, puuid: STRANGER, hoursAgo: 30, lp: 10, ...named("Mira") },
      { id: 8, puuid: STRANGER, hoursAgo: 20, lp: 95, ...named("Mira") },
    ]);
  });

  test("sees the LP of their own accounts, as one person, and no one else's", async () => {
    expect(await values(own, preset("who-climbed"))).toEqual([
      ["Mira#NA1", 7, 2],
    ]);
  });

  test("gets nothing by naming another player", async () => {
    const query = EVERY_GAME.replace(
      "GROUP BY",
      "AND player('Otto#NA1') GROUP BY",
    );
    expect(await values(guildScope(HOME), query)).toHaveLength(2);
    expect(await values(own, query)).toEqual([]);
  });

  test("gets a My week of all their accounts, whichever they name", async () => {
    for (const name of ["Mira#NA1", "Smurf#NA1"]) {
      const rows = await report(own, myWeekPreset(name).query);
      expect(summarizeMyWeek(rows)).toMatchObject({ games: 4, lpGained: 7 });
    }
  });

  test("can name an account Scout has no game for under that Riot ID", async () => {
    const renamed = ownAccountsScope([
      { puuid: MIRA, gameName: "Renamed Now", tagLine: "NA1" },
      { puuid: MIRA_SECOND, gameName: "Smurf", tagLine: "NA1" },
      { puuid: AWAY_PLAYER, gameName: "Idle", tagLine: "NA1" },
    ]);
    for (const name of ["Renamed Now#NA1", "idle#na1"]) {
      const rows = await report(renamed, myWeekPreset(name).query);
      expect(summarizeMyWeek(rows)).toMatchObject({ games: 4, lpGained: 7 });
    }
  });

  test("can ask about one account by its Riot ID columns", async () => {
    const query = EVERY_GAME.replace(
      "GROUP BY",
      "AND riot_id_game_name = 'Smurf' AND riot_id_tagline = 'NA1' GROUP BY",
    );
    expect(await values(own, query)).toEqual([
      [matchId(3), null],
      [matchId(4), -15],
    ]);
  });
});

test("Best duos ranks pairs by how often they win together", async () => {
  await play(
    [1, 2, 3, 4, 5].flatMap((id) => [
      { id, puuid: MIRA, hoursAgo: id * 10, win: id !== 1 },
      { id, puuid: OTTO, hoursAgo: id * 10, win: id !== 1 },
    ]),
  );
  const rows = await report(guildScope(HOME), preset("best-duos"));
  expect(rows.map((row) => row.values)).toEqual([
    [
      expect.objectContaining({ column: "win_rate", value: 0.8 }),
      expect.objectContaining({ column: "wins", value: 4 }),
      expect.objectContaining({ column: "games", value: 5 }),
    ],
  ]);
});
