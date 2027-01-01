import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import {
  RiotMatchIdSchema,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import { beforeEach, describe, expect, test } from "vitest";
import { resolveLakeDir } from "#src/report-lake/paths.ts";
import {
  resetTestLake,
  writeTestLake,
} from "#src/testing/report-lake/test-report-lake.ts";
import { testGuildId, testPuuid } from "#src/testing/test-ids.ts";
import {
  fetchPlayerMatchHistory,
  readPlayerChampionPool,
  readTeamTotalsForMatches,
} from "#src/reports/duckdb/lake-reads.ts";
import { readHistoryRosters } from "#src/reports/duckdb/community/history-roster.ts";
import { withLakePage } from "#src/reports/duckdb/consumer/pages/lake-page.ts";

/**
 * Profile reads run over the raw matches table with no accounts join, so the
 * properties guarded here are the ones nothing downstream would catch:
 *
 *  - a Scout Player owns several accounts, and the profile must aggregate them
 *    as one person (the thing op.gg structurally cannot do);
 *  - team denominators must see participants the requesting player is not,
 *    which only works because the team query filters on match_id alone.
 */

const lakeDir = resolveLakeDir();
const serverId = testGuildId("515151");
const base = new Date(Date.UTC(2026, 4, 17, 12, 0, 0));

const MAIN = testPuuid("profile-main");
const SMURF = testPuuid("profile-smurf");

function at(offsetMinutes: number): Date {
  return new Date(base.getTime() + offsetMinutes * 60_000);
}

type FactOverrides = {
  puuid?: LeaguePuuid;
  win?: boolean;
  kills?: number;
  championId?: number;
  championName?: string;
  teamId?: number;
  totalDamageDealtToChampions?: number;
  playerId?: number;
  teamPosition?: string;
};

function fact(matchId: RiotMatchId, when: Date, overrides: FactOverrides = {}) {
  return {
    playerId: overrides.playerId ?? 1,
    playerAlias: "Profile Player",
    matchId,
    puuid: overrides.puuid ?? MAIN,
    queue: "solo",
    win: overrides.win ?? true,
    surrendered: false,
    kills: overrides.kills ?? 5,
    deaths: 2,
    assists: 7,
    championId: overrides.championId ?? 22,
    championName: overrides.championName ?? "Ashe",
    teamId: overrides.teamId ?? 100,
    totalDamageDealtToChampions:
      overrides.totalDamageDealtToChampions ?? 12_000,
    gameCreationAt: when,
    ...(overrides.teamPosition === undefined
      ? {}
      : { teamPosition: overrides.teamPosition }),
  };
}

beforeEach(async () => {
  await resetTestLake(lakeDir);
});

describe("fetchPlayerMatchHistory", () => {
  test("filters champions before the game limit and reads the match roster", async () => {
    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        fact(RiotMatchIdSchema.parse("NA1_9100000030"), at(0)),
        fact(RiotMatchIdSchema.parse("NA1_9100000000"), at(60), {
          championName: "Ahri",
          championId: 103,
        }),
        fact(RiotMatchIdSchema.parse("NA1_9100000020"), at(120)),
        fact(RiotMatchIdSchema.parse("NA1_9100000020"), at(120), {
          puuid: SMURF,
          playerId: 2,
          teamId: 200,
          championName: "Jinx",
          championId: 222,
        }),
      ],
    });
    const rows = await fetchPlayerMatchHistory({
      puuids: [MAIN],
      championSearch: "asH",
      limit: 1,
      lakeDir,
    });
    expect(rows.map((row) => row.match_id)).toEqual(["NA1_9100000020"]);
    const next = await fetchPlayerMatchHistory({
      puuids: [MAIN],
      championSearch: "ash",
      limit: 1,
      cursor: {
        gameCreationMs: rows[0]?.game_creation_ms ?? 0,
        matchId: RiotMatchIdSchema.parse(rows[0]?.match_id ?? ""),
      },
      lakeDir,
    });
    expect(next.map((row) => row.match_id)).toEqual(["NA1_9100000030"]);
    const roster = await withLakePage(
      lakeDir,
      async (page) =>
        await readHistoryRosters(page, {
          matchIds: [RiotMatchIdSchema.parse("NA1_9100000020")],
        }),
    );
    expect(roster.map((row) => row.champion_name)).toEqual(["Ashe", "Jinx"]);
  });

  test("returns one row per match, newest first", async () => {
    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        fact(RiotMatchIdSchema.parse("NA1_1"), at(0)),
        fact(RiotMatchIdSchema.parse("NA1_2"), at(60)),
        fact(RiotMatchIdSchema.parse("NA1_3"), at(120)),
      ],
    });

    const rows = await fetchPlayerMatchHistory({
      puuids: [MAIN],
      limit: 10,
      lakeDir,
    });

    expect(rows.map((row) => row.match_id)).toEqual([
      "NA1_3",
      "NA1_2",
      "NA1_1",
    ]);
    expect(rows[0]).toMatchObject({
      item0: 1055,
      item6: 3340,
      summoner_spell_2_id: 7,
      primary_rune_0_id: 8005,
    });
  });

  test("aggregates every account of one player into a single history", async () => {
    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        fact(RiotMatchIdSchema.parse("NA1_9100000040"), at(0)),
        fact(RiotMatchIdSchema.parse("NA1_9100000090"), at(60), {
          puuid: SMURF,
        }),
      ],
    });

    const bothAccounts = await fetchPlayerMatchHistory({
      puuids: [MAIN, SMURF],
      limit: 10,
      lakeDir,
    });
    const mainOnly = await fetchPlayerMatchHistory({
      puuids: [MAIN],
      limit: 10,
      lakeDir,
    });

    expect(bothAccounts.map((row) => row.match_id)).toEqual([
      "NA1_9100000090",
      "NA1_9100000040",
    ]);
    // Passing fewer puuids must narrow the result — this is the whole
    // authorization surface, so it has to actually filter.
    expect(mainOnly.map((row) => row.match_id)).toEqual(["NA1_9100000040"]);
  });

  test("lists a match once when two of the player's puuids appear in it", async () => {
    // mergePlayers can leave one Player holding two PUUIDs that met in a game.
    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        fact(RiotMatchIdSchema.parse("NA1_9100000050"), at(0), {
          puuid: MAIN,
          teamId: 100,
        }),
        fact(RiotMatchIdSchema.parse("NA1_9100000050"), at(0), {
          puuid: SMURF,
          teamId: 200,
          win: false,
        }),
      ],
    });

    const rows = await fetchPlayerMatchHistory({
      puuids: [MAIN, SMURF],
      limit: 10,
      lakeDir,
    });

    expect(rows).toHaveLength(1);
  });

  test("keyset cursor walks pages without repeating or skipping a match", async () => {
    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        fact(RiotMatchIdSchema.parse("NA1_1"), at(0)),
        fact(RiotMatchIdSchema.parse("NA1_2"), at(60)),
        fact(RiotMatchIdSchema.parse("NA1_3"), at(120)),
        fact(RiotMatchIdSchema.parse("NA1_4"), at(180)),
      ],
    });

    const first = await fetchPlayerMatchHistory({
      puuids: [MAIN],
      limit: 2,
      lakeDir,
    });
    const last = first.at(-1);
    if (last === undefined) throw new Error("expected a first page");

    const second = await fetchPlayerMatchHistory({
      puuids: [MAIN],
      limit: 2,
      cursor: { gameCreationMs: last.game_creation_ms, matchId: last.match_id },
      lakeDir,
    });

    expect(first.map((row) => row.match_id)).toEqual(["NA1_4", "NA1_3"]);
    expect(second.map((row) => row.match_id)).toEqual(["NA1_2", "NA1_1"]);
  });

  test("filters by queue when asked", async () => {
    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        fact(RiotMatchIdSchema.parse("NA1_9100000100"), at(0)),
        {
          ...fact(RiotMatchIdSchema.parse("NA1_9100000010"), at(60)),
          queue: "aram",
        },
      ],
    });

    const rows = await fetchPlayerMatchHistory({
      puuids: [MAIN],
      limit: 10,
      queue: "aram",
      lakeDir,
    });

    expect(rows.map((row) => row.match_id)).toEqual(["NA1_9100000010"]);
  });

  test("returns nothing for an empty puuid list rather than everything", async () => {
    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [fact(RiotMatchIdSchema.parse("NA1_1"), at(0))],
    });

    expect(
      await fetchPlayerMatchHistory({ puuids: [], limit: 10, lakeDir }),
    ).toEqual([]);
  });
});

describe("readPlayerChampionPool", () => {
  test("totals per champion across every account, most played first", async () => {
    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        fact(RiotMatchIdSchema.parse("NA1_1"), at(0), {
          championId: 22,
          championName: "Ashe",
        }),
        fact(RiotMatchIdSchema.parse("NA1_2"), at(60), {
          championId: 22,
          championName: "Ashe",
          win: false,
        }),
        fact(RiotMatchIdSchema.parse("NA1_3"), at(120), {
          puuid: SMURF,
          championId: 22,
          championName: "Ashe",
        }),
        fact(RiotMatchIdSchema.parse("NA1_4"), at(180), {
          championId: 64,
          championName: "LeeSin",
        }),
      ],
    });

    const pool = await withLakePage(
      lakeDir,
      async (page) =>
        await readPlayerChampionPool(page, { puuids: [MAIN, SMURF] }),
    );

    expect(pool).toHaveLength(2);
    const [ashe, lee] = pool;
    if (ashe === undefined || lee === undefined) {
      throw new Error("expected two champions");
    }
    expect(ashe.champion_name).toBe("Ashe");
    expect(ashe.games).toBe(3);
    expect(ashe.wins).toBe(2);
    expect(lee.champion_name).toBe("LeeSin");
    expect(lee.games).toBe(1);
  });

  test("excludes INVALID and empty team positions from mode position", async () => {
    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        fact(RiotMatchIdSchema.parse("NA1_9100000060"), at(0), {
          championId: 22,
          championName: "Ashe",
          teamPosition: "INVALID",
        }),
        fact(RiotMatchIdSchema.parse("NA1_9100000070"), at(60), {
          championId: 22,
          championName: "Ashe",
          teamPosition: "INVALID",
        }),
        fact(RiotMatchIdSchema.parse("NA1_9100000080"), at(120), {
          championId: 22,
          championName: "Ashe",
          teamPosition: "BOTTOM",
        }),
      ],
    });

    const pool = await withLakePage(
      lakeDir,
      async (page) => await readPlayerChampionPool(page, { puuids: [MAIN] }),
    );

    expect(pool).toHaveLength(1);
    expect(pool[0]?.team_position).toBe("BOTTOM");
  });
});

describe("readTeamTotalsForMatches", () => {
  test("sums participants the requesting player cannot see", async () => {
    // The player is one of five; the other four are untracked. A puuid-filtered
    // implementation would return the player's own 5 kills as the team total
    // and make kill participation exactly 1.0 in every game.
    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        fact(RiotMatchIdSchema.parse("NA1_9100000110"), at(0), {
          kills: 5,
          teamId: 100,
          totalDamageDealtToChampions: 10_000,
        }),
      ],
      untrackedMatchFacts: [
        fact(RiotMatchIdSchema.parse("NA1_9100000110"), at(0), {
          playerId: 91,
          puuid: testPuuid("ally-a"),
          kills: 3,
          teamId: 100,
          totalDamageDealtToChampions: 5000,
        }),
        fact(RiotMatchIdSchema.parse("NA1_9100000110"), at(0), {
          playerId: 92,
          puuid: testPuuid("ally-b"),
          kills: 2,
          teamId: 100,
          totalDamageDealtToChampions: 5000,
        }),
        fact(RiotMatchIdSchema.parse("NA1_9100000110"), at(0), {
          playerId: 93,
          puuid: testPuuid("enemy-a"),
          kills: 7,
          teamId: 200,
          totalDamageDealtToChampions: 9000,
          win: false,
        }),
      ],
    });

    const totals = await withLakePage(
      lakeDir,
      async (page) =>
        await readTeamTotalsForMatches(page, {
          matchIds: [RiotMatchIdSchema.parse("NA1_9100000110")],
        }),
    );

    const blue = totals.find((row) => row.team_id === 100);
    const red = totals.find((row) => row.team_id === 200);
    if (blue === undefined || red === undefined) {
      throw new Error("expected both teams");
    }
    expect(blue.team_kills).toBe(10);
    expect(blue.team_damage_to_champions).toBe(20_000);
    // Partitioned per team, not per match.
    expect(red.team_kills).toBe(7);
  });
});
