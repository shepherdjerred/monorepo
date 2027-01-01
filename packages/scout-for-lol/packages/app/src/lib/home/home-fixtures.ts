import { DiscordGuildIdSchema, RiotMatchIdSchema } from "@scout-for-lol/data";
import type { HomeData } from "#src/lib/home/home-page.ts";

/** The moment the fixture Home was read: six minutes into the live game. */
export const HOME_NOW = new Date("2026-06-01T20:06:30.000Z");
const HOUR_MS = 3_600_000;
const NOW_MS = HOME_NOW.getTime();

export const RIFT = DiscordGuildIdSchema.parse("100000000000000051");
export const MIDNIGHT = DiscordGuildIdSchema.parse("100000000000000052");

function matchId(index: number) {
  return RiotMatchIdSchema.parse(
    `NA1_55000009${index.toString().padStart(2, "0")}`,
  );
}

type Rank = NonNullable<HomeData["you"]>["rank"]["solo"];

function rank(
  tier: NonNullable<Rank>["tier"],
  division: NonNullable<Rank>["division"],
  lp: number,
): NonNullable<Rank> {
  return { tier, division, lp, wins: 60, losses: 55 };
}

/** Northstar's Home, as the design shows it: a friend in a game and a week of lines. */
export function homeFixture(overrides: Partial<HomeData> = {}): HomeData {
  return {
    servers: "available",
    viewer: { name: "Northstar", playerId: 3 },
    guilds: [
      { id: RIFT, name: "Rift Study Group" },
      { id: MIDNIGHT, name: "Midnight Scrims" },
    ],
    live: {
      riotMatchId: "NA1_5500000777",
      queueId: 420,
      startedAt: "2026-06-01T20:00:10.000Z",
      detectedAt: "2026-06-01T20:00:40.000Z",
      friends: [
        {
          playerId: 7,
          alias: "RiverQuartz",
          isYou: false,
          championId: 103,
          lane: "middle",
        },
      ],
    },
    feed: [
      {
        kind: "game",
        playerId: 7,
        alias: "RiverQuartz",
        guildIds: [RIFT],
        at: NOW_MS - 2 * HOUR_MS,
        matchId: matchId(1),
        win: true,
        championId: 222,
        championName: "Jinx",
        queueId: 420,
        kills: 10,
        deaths: 3,
        assists: 9,
        withYou: true,
      },
      {
        kind: "game",
        playerId: 8,
        alias: "TidalWren",
        guildIds: [MIDNIGHT],
        at: NOW_MS - 2 * HOUR_MS - 60_000,
        matchId: matchId(2),
        win: false,
        championId: 412,
        championName: "Thresh",
        queueId: 420,
        kills: 1,
        deaths: 4,
        assists: 18,
        withYou: false,
      },
      {
        kind: "streak",
        playerId: 9,
        alias: "Oakheart",
        guildIds: [RIFT, MIDNIGHT],
        at: NOW_MS - 5 * HOUR_MS,
        games: 6,
        atLeast: false,
      },
      {
        kind: "pentakill",
        playerId: 10,
        alias: "Quillon",
        guildIds: [MIDNIGHT],
        at: NOW_MS - 30 * HOUR_MS,
        matchId: matchId(3),
        championId: 157,
        championName: "Yasuo",
      },
      {
        kind: "rankUp",
        playerId: 11,
        alias: "Halcyon",
        guildIds: [RIFT],
        at: NOW_MS - 31 * HOUR_MS,
        queue: "solo",
        rank: rank("platinum", 1, 0),
      },
      {
        kind: "game",
        playerId: 8,
        alias: "TidalWren",
        guildIds: [MIDNIGHT],
        at: NOW_MS - 50 * HOUR_MS,
        matchId: matchId(4),
        win: true,
        championId: 40,
        championName: "Janna",
        queueId: 420,
        kills: 2,
        deaths: 1,
        assists: 21,
        withYou: false,
      },
    ],
    you: {
      playerId: 3,
      alias: "Northstar",
      rank: {
        solo: rank("emerald", 2, 64),
        flex: rank("platinum", 1, 12),
      },
      form: {
        games: 20,
        wins: 12,
        streak: { result: "win", games: 3, atLeast: false },
      },
    },
    climbers: [
      { playerId: 3, alias: "Northstar", isYou: true, lpDelta: 63 },
      { playerId: 11, alias: "Halcyon", isYou: false, lpDelta: 41 },
      { playerId: 9, alias: "Oakheart", isYou: false, lpDelta: 38 },
    ],
    challenge: {
      runId: "1b4e28ba-2fa1-41d2-883f-0016d3cca427",
      title: "Three champions",
      summary: "Win 3 games on a champion you haven't played this act.",
      done: 1,
      total: 3,
    },
    ...overrides,
  };
}
