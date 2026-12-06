import { describe, expect, test } from "vitest";
import {
  AccountIdSchema,
  ChampionIdSchema,
  PlayerIdSchema,
} from "@scout-for-lol/data";
import {
  buildMatchLeaderboardEntries,
  statsByPlayerIdFromResult,
  type MatchPlayerStats,
} from "#src/league/competition/leaderboard-match.ts";
import type { PlayerWithAccounts } from "#src/league/competition/processors/types.ts";
import type { ReportResultRow } from "#src/reports/query/query-types.ts";
import { testAccountId, testPuuid } from "#src/testing/test-ids.ts";

function makePlayer(id: number, alias: string): PlayerWithAccounts {
  return {
    id: PlayerIdSchema.parse(id),
    alias,
    discordId: testAccountId(String(id)),
    accounts: [
      {
        id: AccountIdSchema.parse(id),
        alias,
        puuid: testPuuid(`unit-${String(id)}`),
        region: "AMERICA_NORTH",
      },
    ],
  };
}

function makeRow(
  playerId: number,
  label: string,
  values: { column: string; value: number | string | null }[],
): ReportResultRow {
  return {
    label,
    dimensions: [label],
    keys: [label],
    mentionIdentity: {
      kind: "player",
      playerId,
      alias: label,
      discordId: null,
    },
    values: values.map((entry) => ({
      ...entry,
      sampleSize: 1,
      games: 1,
    })),
  };
}

const playerA = makePlayer(1, "Alpha");
const playerB = makePlayer(2, "Beta");

describe("statsByPlayerIdFromResult", () => {
  test("extracts stats for all four match-based criteria", () => {
    const gamesStats = statsByPlayerIdFromResult(
      { type: "MOST_GAMES_PLAYED", queues: ["solo"] },
      { rows: [makeRow(1, "Alpha", [{ column: "games", value: 7 }])] },
    );
    expect(gamesStats.get(playerA.id)).toEqual({
      games: 7,
      wins: 0,
      winRate: null,
    });

    const winsStats = statsByPlayerIdFromResult(
      { type: "MOST_WINS_PLAYER", queues: ["solo"] },
      {
        rows: [
          makeRow(1, "Alpha", [
            { column: "wins", value: 4 },
            { column: "games", value: 7 },
          ]),
        ],
      },
    );
    expect(winsStats.get(playerA.id)).toEqual({
      games: 7,
      wins: 4,
      winRate: null,
    });

    const champStats = statsByPlayerIdFromResult(
      {
        type: "MOST_WINS_CHAMPION",
        championId: ChampionIdSchema.parse(157),
        queues: ["solo"],
      },
      {
        rows: [
          makeRow(1, "Alpha", [
            { column: "wins", value: 2 },
            { column: "games", value: 3 },
          ]),
        ],
      },
    );
    expect(champStats.get(playerA.id)).toEqual({
      games: 3,
      wins: 2,
      winRate: null,
    });

    const rateStats = statsByPlayerIdFromResult(
      { type: "HIGHEST_WIN_RATE", minGames: 5, queues: ["solo"] },
      {
        rows: [
          makeRow(1, "Alpha", [
            { column: "win_rate", value: 0.75 },
            { column: "games", value: 8 },
            { column: "wins", value: 6 },
          ]),
        ],
      },
    );
    expect(rateStats.get(playerA.id)).toEqual({
      games: 8,
      wins: 6,
      winRate: 0.75,
    });
  });

  test("fails loudly when player identity or expected numeric output is missing", () => {
    const rowWithoutIdentity: ReportResultRow = {
      label: "Unknown",
      dimensions: ["Unknown"],
      keys: ["Unknown"],
      mentionIdentity: null,
      values: [{ column: "games", value: 1, sampleSize: 1, games: 1 }],
    };
    expect(() =>
      statsByPlayerIdFromResult(
        { type: "MOST_GAMES_PLAYED", queues: ["solo"] },
        { rows: [rowWithoutIdentity] },
      ),
    ).toThrow("missing its player identity");

    expect(() =>
      statsByPlayerIdFromResult(
        { type: "MOST_WINS_PLAYER", queues: ["solo"] },
        { rows: [makeRow(1, "Alpha", [{ column: "wins", value: 3 }])] },
      ),
    ).toThrow('missing numeric column "games"');
  });
});

describe("buildMatchLeaderboardEntries", () => {
  test("includes zero-game participants for game/win criteria and preserves metadata shapes", () => {
    const stats = new Map<typeof playerA.id, MatchPlayerStats>([
      [playerA.id, { games: 5, wins: 3, winRate: null }],
    ]);

    const gamesEntries = buildMatchLeaderboardEntries(
      { type: "MOST_GAMES_PLAYED", queues: ["solo"] },
      [playerA, playerB],
      stats,
    );
    expect(gamesEntries).toEqual([
      {
        playerId: playerA.id,
        playerName: "Alpha",
        score: 5,
        discordId: playerA.discordId,
      },
      {
        playerId: playerB.id,
        playerName: "Beta",
        score: 0,
        discordId: playerB.discordId,
      },
    ]);

    const winsEntries = buildMatchLeaderboardEntries(
      { type: "MOST_WINS_PLAYER", queues: ["solo"] },
      [playerA, playerB],
      stats,
    );
    expect(winsEntries).toEqual([
      {
        playerId: playerA.id,
        playerName: "Alpha",
        score: 3,
        metadata: { wins: 3, games: 5, losses: 2 },
        discordId: playerA.discordId,
      },
      {
        playerId: playerB.id,
        playerName: "Beta",
        score: 0,
        metadata: { wins: 0, games: 0, losses: 0 },
        discordId: playerB.discordId,
      },
    ]);

    const yasuoId = ChampionIdSchema.parse(157);
    const champEntries = buildMatchLeaderboardEntries(
      { type: "MOST_WINS_CHAMPION", championId: yasuoId, queues: ["solo"] },
      [playerA, playerB],
      stats,
    );
    expect(champEntries).toEqual([
      {
        playerId: playerA.id,
        playerName: "Alpha",
        score: 3,
        metadata: { championId: yasuoId, wins: 3, games: 5, losses: 2 },
        discordId: playerA.discordId,
      },
      {
        playerId: playerB.id,
        playerName: "Beta",
        score: 0,
        metadata: { championId: yasuoId, wins: 0, games: 0, losses: 0 },
        discordId: playerB.discordId,
      },
    ]);
  });

  test("omits participants below minGames for HIGHEST_WIN_RATE", () => {
    const stats = new Map<typeof playerA.id, MatchPlayerStats>([
      [playerA.id, { games: 10, wins: 8, winRate: 0.8 }],
      [playerB.id, { games: 9, wins: 9, winRate: 1 }],
    ]);

    const entries = buildMatchLeaderboardEntries(
      { type: "HIGHEST_WIN_RATE", minGames: 10, queues: ["solo"] },
      [playerA, playerB],
      stats,
    );

    expect(entries).toEqual([
      {
        playerId: playerA.id,
        playerName: "Alpha",
        score: 0.8,
        metadata: { wins: 8, games: 10, losses: 2, winRate: 0.8 },
        discordId: playerA.discordId,
      },
    ]);
  });
});
