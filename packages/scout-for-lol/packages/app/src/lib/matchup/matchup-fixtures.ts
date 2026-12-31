import { RiotMatchIdSchema } from "@scout-for-lol/data";
import type {
  MatchupData,
  MatchupRecentGame,
} from "#src/lib/matchup/matchup-page.ts";

export const NOW_MS = Date.UTC(2026, 11, 3, 12);
const DAY_MS = 86_400_000;

function game(
  index: number,
  overrides: Partial<MatchupRecentGame>,
): MatchupRecentGame {
  return {
    matchId: RiotMatchIdSchema.parse(
      `NA1_${(5_500_000_100 + index).toString()}`,
    ),
    playerId: 3,
    win: true,
    playedAtMs: NOW_MS - 2 * DAY_MS,
    kills: 8,
    deaths: 3,
    assists: 7,
    at15: "ahead",
    lpDelta: 20,
    ...overrides,
  };
}

/** Ahri against Syndra in mid: the viewer won 1 of 5, friends 3 of 8. */
export function matchupFixture(overrides?: Partial<MatchupData>): MatchupData {
  return {
    status: "available",
    servers: "available",
    champion: { championId: 103, name: "Ahri" },
    opponent: { championId: 134, name: "Syndra" },
    lane: "middle",
    you: { games: 5, wins: 1, ahead15: { games: 5, ahead: 1 } },
    friends: { games: 8, wins: 3, ahead15: { games: 7, ahead: 5 } },
    // Everyone's 12 games with a checkpoint: ahead in 5 (won 4), level in 1
    // (won 1), behind in 6 (won 1).
    standings: {
      ahead: { games: 5, wins: 4 },
      even: { games: 1, wins: 1 },
      behind: { games: 6, wins: 1 },
    },
    recent: [
      game(1, {
        win: false,
        kills: 4,
        deaths: 5,
        assists: 5,
        at15: "behind",
        lpDelta: -19,
      }),
      game(2, { playedAtMs: NOW_MS - 9 * DAY_MS }),
      game(3, {
        win: false,
        at15: null,
        lpDelta: null,
        playedAtMs: NOW_MS - 20 * DAY_MS,
      }),
    ],
    ...overrides,
  };
}
