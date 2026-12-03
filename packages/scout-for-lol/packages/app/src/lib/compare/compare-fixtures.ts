import { RiotMatchIdSchema } from "@scout-for-lol/data";
import type { CompareData } from "#src/lib/compare/compare.ts";

/** The time the fixture games were played around. */
export const COMPARE_NOW = new Date("2026-06-01T20:00:00.000Z");
const DAY_MS = 86_400_000;

function matchId(index: number) {
  return RiotMatchIdSchema.parse(`NA1_${(5_600_000_000 + index).toString()}`);
}

/** Newest first, six wins in nine, the way the endpoint returns them. */
const TOGETHER_WINS = [true, true, false, true, true, false, true, false, true];

/** Three meetings, newest first: the left side wins one, the right two. */
const MEETING_WINNERS = ["left", "right", "right"] as const;

/**
 * Northstar (you, Emerald II 64 LP, won 12 of 20) beside RiverQuartz
 * (Emerald I 22 LP, won 13 of 20): nine games together, three against each
 * other, and Ahri and Jinx in common.
 */
export function compareFixture(overrides?: Partial<CompareData>): CompareData {
  return {
    left: {
      playerId: 3,
      alias: "Northstar",
      isYou: true,
      rank: { tier: "emerald", division: 2, lp: 64, wins: 30, losses: 20 },
      form: { games: 20, wins: 12 },
    },
    right: {
      playerId: 7,
      alias: "RiverQuartz",
      isYou: false,
      rank: { tier: "emerald", division: 1, lp: 22, wins: 41, losses: 30 },
      form: { games: 20, wins: 13 },
    },
    // Northstar was ahead at 15 minutes in 11 of 19, RiverQuartz in 8 of 13.
    lane: {
      status: "available",
      left: { games: 19, ahead: 11 },
      right: { games: 13, ahead: 8 },
    },
    together: {
      games: 9,
      wins: 6,
      matches: TOGETHER_WINS.map((win, index) => ({
        matchId: matchId(index),
        gameCreationMs: COMPARE_NOW.getTime() - (index + 1) * DAY_MS,
        win,
      })),
    },
    against: MEETING_WINNERS.map((winner, index) => ({
      matchId: matchId(100 + index),
      gameCreationMs: COMPARE_NOW.getTime() - (index + 10) * DAY_MS,
      winner,
    })),
    champions: [
      {
        championId: 103,
        championName: "Ahri",
        left: { games: 41, wins: 25 },
        right: { games: 34, wins: 22 },
      },
      {
        championId: 222,
        championName: "Jinx",
        left: { games: 3, wins: 1 },
        right: { games: 22, wins: 13 },
      },
    ],
    ...overrides,
  };
}
