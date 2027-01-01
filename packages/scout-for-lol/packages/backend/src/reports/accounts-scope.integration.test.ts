import { RiotMatchIdSchema } from "@scout-for-lol/domain/identity/brands.ts";
import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { resolveLakeDir } from "#src/report-lake/paths.ts";
import { ScopeRefusedError } from "#src/reports/duckdb/plan-source.ts";
import { ownAccountsScope } from "#src/reports/duckdb/scope.ts";
import { executeReportQuery } from "#src/reports/query/query-engine.ts";
import {
  resetTestLake,
  writeTestLake,
} from "#src/testing/report-lake/test-report-lake.ts";
import type { TestLakeMatchFact } from "#src/testing/report-lake/rows.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import {
  testAccountId,
  testGuildId,
  testPuuid,
} from "#src/testing/test-ids.ts";

/**
 * The `accounts` scope: named Riot accounts, whoever tracks them. The person
 * asking shares no server, so nothing a server says about a player, its own
 * name for them included, may reach an answer.
 */

const { prisma } = createTestDatabase("report-accounts-scope-test");
const SERVER = testGuildId("616161");
const now = new Date(Date.UTC(2026, 4, 17, 12, 0, 0));
const lakeDir = resolveLakeDir();
const BOUND = "game_creation_at >= CURRENT_TIMESTAMP - INTERVAL 30 DAY";
const MAIN = testPuuid("accounts-main");
const SMURF = testPuuid("accounts-smurf");
const STRANGER = testPuuid("accounts-stranger");

const mine = ownAccountsScope([
  { puuid: MAIN, gameName: "Mira", tagLine: "NA1" },
  { puuid: SMURF, gameName: "Mira Two", tagLine: "NA1" },
]);

function game(input: {
  id: string;
  puuid: LeaguePuuid;
  playerId: number;
  alias: string;
}): TestLakeMatchFact {
  return {
    playerId: input.playerId,
    playerAlias: input.alias,
    riotIdGameName: `In Game ${input.id}`,
    accountServerIds: [SERVER],
    discordId: testAccountId("7001"),
    matchId: RiotMatchIdSchema.parse(input.id),
    puuid: input.puuid,
    queue: "solo",
    win: true,
    surrendered: false,
    kills: 1,
    deaths: 1,
    assists: 1,
    teamId: 100,
    gameCreationAt: now,
  };
}

async function run(where = "", source = "match_participants", by = "player") {
  return await executeReportQuery({
    prisma,
    scope: mine,
    queryText: `SELECT COUNT(*) AS games FROM ${source} WHERE ${BOUND} ${where} GROUP BY ${by}`,
    now,
  });
}

beforeEach(async () => {
  await resetTestLake(lakeDir);
  await writeTestLake(lakeDir, {
    serverId: SERVER,
    matchFacts: [
      game({ id: "NA1_1", puuid: MAIN, playerId: 11, alias: "secret name" }),
      game({ id: "NA1_2", puuid: SMURF, playerId: 11, alias: "secret name" }),
      game({ id: "NA1_3", puuid: STRANGER, playerId: 12, alias: "stranger" }),
    ],
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("accounts scope", () => {
  test("counts only these accounts, as one person, by Riot ID", async () => {
    const { rows } = await run();
    expect(rows.map((row) => row.label)).toEqual(["Mira#NA1"]);
    expect(rows[0]?.values[0]?.value).toBe(2);
  });

  test("carries nothing a server knows about the player", async () => {
    const result = JSON.stringify(await run());
    expect(result).not.toContain("secret name");
    expect(result).not.toContain("stranger");
    expect(result).not.toContain(testAccountId("7001"));
    expect(result).not.toContain('"playerId":11');
    expect(result).not.toContain('"playerId":-1');
  });

  test("does not resolve a server's private name for a player", async () => {
    await expect(run("AND player = player('secret name')")).rejects.toThrow(
      /did not match|No player/i,
    );
  });

  test("naming someone else finds none of their games", async () => {
    const { rows } = await run("AND player = player('In Game NA1_3#NA1')");
    expect(rows).toEqual([]);
  });

  test("refuses sources that name no player and groups of players", async () => {
    await expect(run("", "match_teams", "side")).rejects.toThrow();
    await expect(run("", "player_groups", "group(2)")).rejects.toThrow(
      ScopeRefusedError,
    );
  });

  test("needs at least one account", () => {
    expect(() => ownAccountsScope([])).toThrow();
  });
});
