import {
  ExploreMatchCardSchema,
  type ExploreMatchCard,
  type RiotMatchId,
} from "@scout-for-lol/data";

const LANES = ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"] as const;

const BLUE = [
  ["Oakheart", "Aatrox", 266, 5, 3, 7],
  ["FernHollow", "LeeSin", 64, 6, 4, 12],
  ["RiverQuartz", "Ahri", 103, 12, 4, 10],
  ["PebbleDrift", "Jinx", 222, 14, 5, 8],
  ["TidalWren", "Thresh", 412, 4, 6, 21],
] as const;
const RED = [
  ["CinderMoth", "Garen", 86, 6, 7, 5],
  ["LarkSpindle", "Vi", 254, 4, 9, 9],
  ["DuskMarten", "Yasuo", 157, 11, 8, 8],
  ["SaltHarbor", "Caitlyn", 51, 6, 8, 7],
  ["MossLantern", "Lux", 99, 1, 9, 14],
] as const;

function participants(rows: typeof BLUE | typeof RED, firstId: number) {
  return rows.map(
    ([gameName, championName, championId, kills, deaths, assists], index) => ({
      participantId: firstId + index,
      riotId: { gameName, tagLine: "TEST" },
      championId,
      championName,
      position: LANES[index] ?? "",
      kills,
      deaths,
      assists,
      creepScore: index === 4 ? 31 : 180 + index * 9,
      goldEarned: 9000 + kills * 450,
      visionScore: 14 + index * 6,
      damageToChampions: 9000 + kills * 1300,
      killParticipation: 0.5,
      damageShare: 0.2,
      objectives: { turrets: 1, inhibitors: 0, barons: 0, dragons: 0 },
    }),
  );
}

/** One synthetic five against five, at the size a chat asked for. */
export function matchCard(
  size: ExploreMatchCard["size"],
  matchId: RiotMatchId,
): ExploreMatchCard {
  return ExploreMatchCardSchema.parse({
    size,
    match: {
      matchId,
      gameCreationMs: 1_788_627_280_000,
      gameDurationSeconds: 1728,
      queue: "solo",
      queueId: 420,
      gameMode: "CLASSIC",
      gameType: "MATCHED_GAME",
      gameVersion: "16.17.1",
      mapId: 11,
      teams: [
        {
          teamId: 100,
          win: true,
          kills: 41,
          objectives: { turrets: 8, inhibitors: 1, barons: 1, dragons: 3 },
          participants: participants(BLUE, 1),
        },
        {
          teamId: 200,
          win: false,
          kills: 28,
          objectives: { turrets: 3, inhibitors: 0, barons: 0, dragons: 1 },
          participants: participants(RED, 6),
        },
      ],
    },
  });
}
