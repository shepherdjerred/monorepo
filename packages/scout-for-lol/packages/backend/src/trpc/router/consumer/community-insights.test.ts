import { LeaguePuuidSchema } from "@scout-for-lol/domain/identity/league-account.ts";
import {
  RiotMatchIdSchema,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import { describe, expect, test } from "vitest";
import { buildCommunityInsights } from "#src/trpc/router/consumer/community-insights.ts";
import { squadChemistry } from "#src/trpc/router/consumer/squad-chemistry.ts";
import type { GuildMatchRow } from "#src/reports/duckdb/community/community-lake.ts";

const roles = ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"];
const players = [
  {
    id: 1,
    alias: "Alpha",
    accounts: [
      {
        id: 1,
        puuid: LeaguePuuidSchema.parse(
          "main00000000000000000000000000000000000000000000000000000000000000000000000000",
        ),
        riotGameName: "Alpha",
        riotTagLine: "NA1",
        region: "NA1",
      },
      {
        id: 2,
        puuid: LeaguePuuidSchema.parse(
          "smurf0000000000000000000000000000000000000000000000000000000000000000000000000",
        ),
        riotGameName: "Alt",
        riotTagLine: "NA1",
        region: "NA1",
      },
    ],
  },
  {
    id: 2,
    alias: "Beta",
    accounts: [
      {
        id: 3,
        puuid: LeaguePuuidSchema.parse(
          "beta00000000000000000000000000000000000000000000000000000000000000000000000000",
        ),
        riotGameName: "Beta",
        riotTagLine: "NA1",
        region: "NA1",
      },
    ],
  },
  {
    id: 3,
    alias: "Gamma",
    accounts: [
      {
        id: 4,
        puuid: LeaguePuuidSchema.parse(
          "gamma0000000000000000000000000000000000000000000000000000000000000000000000000",
        ),
        riotGameName: "Gamma",
        riotTagLine: "NA1",
        region: "NA1",
      },
    ],
  },
];

function roster(
  matchId: RiotMatchId,
  at: number,
  firstPuuid: string,
): GuildMatchRow[] {
  return Array.from({ length: 10 }, (_, index) => ({
    match_id: matchId,
    game_creation_ms: at,
    queue: "solo",
    queue_id: 420,
    game_mode: "CLASSIC",
    map_id: 11,
    puuid:
      index === 0
        ? firstPuuid
        : index === 1
          ? "beta00000000000000000000000000000000000000000000000000000000000000000000000000"
          : index === 5
            ? "gamma0000000000000000000000000000000000000000000000000000000000000000000000000"
            : `unknown-${index.toString()}`,
    team_id: index < 5 ? 100 : 200,
    player_subteam_id: null,
    participant_id: index + 1,
    riot_id_game_name: `Riot${index.toString()}`,
    riot_id_tagline: "NA1",
    champion_id: 22,
    champion_name: "Ashe",
    team_position: roles[index % 5] ?? "TOP",
    win: index < 5,
    largest_multi_kill: 2,
    kills: 3,
    deaths: 2,
    assists: 5,
    creep_score: 100,
    time_played: 1800,
  }));
}

describe("guild community insights", () => {
  const rows = [
    ...roster(
      RiotMatchIdSchema.parse("NA1_9100000020"),
      1000,
      "main00000000000000000000000000000000000000000000000000000000000000000000000000",
    ),
    ...roster(
      RiotMatchIdSchema.parse("NA1_9100000030"),
      2000,
      "smurf0000000000000000000000000000000000000000000000000000000000000000000000000",
    ),
  ];
  test("counts a smurf's games with a teammate, and squad meetings", () => {
    const insights = buildCommunityInsights({
      players,
      rows,
    });
    expect(
      insights.recentlyPlayedWith.find(
        (relation) => relation.playerId === 1 && relation.guildPlayerId === 2,
      ),
    ).toMatchObject({ games: 2, wins: 2 });
    expect(
      insights.pairs.find((pair) => pair.firstId === 1 && pair.secondId === 2),
    ).toMatchObject({ games: 2, wins: 2 });
    expect(squadChemistry({ players, rows, playerIds: [1, 2] })).toMatchObject({
      games: 2,
      wins: 2,
      lowSample: true,
    });
    expect(squadChemistry({ players, rows, playerIds: [1, 3] }).games).toBe(0);
  });

  test("keeps custom Rift games in standard guild aggregates", () => {
    const customRows = roster(
      RiotMatchIdSchema.parse("NA1_9100000010"),
      3000,
      "main00000000000000000000000000000000000000000000000000000000000000000000000000",
    ).map((row) => ({
      ...row,
      queue: "custom",
      queue_id: 0,
      game_type: "CUSTOM_GAME",
    }));
    const insights = buildCommunityInsights({
      players,
      rows: customRows,
    });
    expect(
      insights.pairs.find((pair) => pair.firstId === 1 && pair.secondId === 2),
    ).toMatchObject({ games: 1, wins: 1 });
    expect(
      squadChemistry({ players, rows: customRows, playerIds: [1, 2] }),
    ).toMatchObject({
      games: 1,
      wins: 1,
    });
  });

  test("leaves Arena games out of who plays with whom", () => {
    const arenaRows = roster(
      RiotMatchIdSchema.parse("NA1_9100000000"),
      3000,
      "main00000000000000000000000000000000000000000000000000000000000000000000000000",
    ).map((row, index) => ({
      ...row,
      queue: "arena",
      queue_id: 1750,
      game_mode: "CHERRY",
      map_id: 30,
      player_subteam_id: Math.floor(index / 2) + 1,
    }));
    expect(buildCommunityInsights({ players, rows: arenaRows })).toEqual({
      recentlyPlayedWith: [],
      pairs: [],
      coverage: [],
    });
  });
});
