import { RiotMatchIdSchema } from "@scout-for-lol/data";
import type {
  ServerPageData,
  ServerRung,
} from "#src/lib/server/server-page.ts";

type Rank = NonNullable<ServerRung["rank"]>;

export function rank(
  tier: Rank["tier"],
  division: Rank["division"],
  lp: number,
): Rank {
  return { tier, division, lp, wins: 40, losses: 38 };
}

function rung(
  place: number,
  playerId: number,
  alias: string,
  rankOrNull: Rank | null,
): ServerRung {
  return { place, playerId, alias, isYou: false, rank: rankOrNull };
}

/** A server of nine, the viewer second, every award earned. */
export function serverFixture(
  overrides?: Partial<ServerPageData>,
): ServerPageData {
  const ladder = [
    rung(1, 7, "RiverQuartz", rank("emerald", 1, 22)),
    { ...rung(2, 1, "Northstar", rank("emerald", 2, 64)), isYou: true },
    rung(3, 8, "TidalWren", rank("platinum", 1, 80)),
    rung(4, 9, "Oakheart", rank("platinum", 2, 45)),
    rung(5, 10, "Quillon", rank("platinum", 3, 12)),
    rung(6, 11, "Vesper", rank("platinum", 4, 60)),
    rung(7, 12, "Marrow", rank("gold", 1, 33)),
    rung(8, 13, "Lanternfish", rank("gold", 2, 71)),
    rung(9, 14, "Wick", null),
  ];
  const ref = (index: number) => {
    const found = ladder[index];
    if (found === undefined) throw new Error("fixture index out of range");
    return {
      playerId: found.playerId,
      alias: found.alias,
      isYou: found.isYou,
    };
  };
  return {
    guild: { id: "1337623164146155593", name: "Rift Study Group" },
    ladder,
    awards: {
      biggestClimb: { player: ref(1), lp: 63 },
      mostGames: { player: ref(2), games: 23 },
      longestStreak: { player: ref(3), wins: 6 },
      playOfTheWeek: {
        player: ref(4),
        matchId: RiotMatchIdSchema.parse("NA1_5500000101"),
        championId: 157,
        championName: "Yasuo",
        multiKill: 5,
      },
    },
    duos: [
      { players: [ref(1), ref(0)], games: 9, wins: 6 },
      { players: [ref(2), ref(3)], games: 7, wins: 5 },
      { players: [ref(4), ref(5)], games: 30, wins: 10 },
    ],
    plays: {
      champions: [
        { championId: 103, championName: "Ahri" },
        { championId: 157, championName: "Yasuo" },
        { championId: 222, championName: "Jinx" },
      ],
    },
    ...overrides,
  };
}
