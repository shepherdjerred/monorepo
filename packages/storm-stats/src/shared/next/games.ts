/** What the Games page reads. */
import { z } from "zod";
import { LeaderboardPageSchema } from "@shepherdjerred/storm-stats/shared/minigames.ts";

export const GAMES_API = {
  overview: "/api/v1/games",
  searchAndDestroy: "/api/v1/games/search-and-destroy",
  player: "/api/v1/games/players/:id",
  kits: "/api/v1/games/kits",
  maps: "/api/v1/games/maps",
  matches: "/api/v1/games/matches",
  match: "/api/v1/games/matches/:id",
  bots: "/api/v1/games/bots",
  colosseum: "/api/v1/games/colosseum",
  survival: "/api/v1/games/survival/:id",
} as const;

const count = z.number().int().nonnegative();
const amount = z.number().nonnegative();

export const PlayerSchema = z.strictObject({
  uuid: z.string(),
  name: z.string(),
  skinHash: z.string().nullable(),
});
export type GamePlayer = z.infer<typeof PlayerSchema>;

const PlayerValueSchema = z.strictObject({
  player: PlayerSchema,
  value: amount,
});
export type PlayerValue = z.infer<typeof PlayerValueSchema>;

export const MatchSummarySchema = z.strictObject({
  matchId: z.string(),
  mapId: z.string(),
  endedAt: z.string(),
  durationMs: count,
  winnerTeam: z.string().nullable(),
  endReason: z.string(),
  humans: count,
  bots: count,
  mostKills: z.strictObject({ player: PlayerSchema, kills: count }).nullable(),
});
export type MatchSummary = z.infer<typeof MatchSummarySchema>;

export const GamesOverviewSchema = z.strictObject({
  matches: count,
  arenaRuns: count,
  highestWave: count,
  vaultsClaimed: count,
  latest: z.array(MatchSummarySchema),
  topKills: z.array(PlayerValueSchema),
  topWaves: z.array(PlayerValueSchema),
  /** The furthest Colosseum run on each Pacific day that had one. */
  waveDays: z.array(z.strictObject({ day: z.string(), wave: count })),
});

export const CareerRowSchema = z.strictObject({
  ...PlayerSchema.shape,
  matches: count,
  wins: count,
  losses: count,
  winRate: amount,
  bestWinStreak: count,
  kitsOwned: count,
  kills: count,
  assists: count,
  deaths: count,
  kdr: amount,
  killsPerMatch: amount,
  damageDealt: amount,
  accuracyPercent: amount,
  bestKillstreak: count,
  arms: count,
  defuses: count,
  explosions: count,
});
export type CareerRow = z.infer<typeof CareerRowSchema>;

export const RECORD_KINDS = [
  "kills",
  "damage",
  "assists",
  "alive",
  "aim",
  "abilities",
] as const;

export const SearchAndDestroySchema = z.strictObject({
  matches: count,
  kills: count,
  arms: count,
  averageDurationMs: count,
  board: z.strictObject({
    rows: z.array(CareerRowSchema),
    page: LeaderboardPageSchema,
  }),
  /** Everyone with a saved scoreboard, to look one up. */
  players: z.array(PlayerSchema),
  records: z.array(
    z.strictObject({
      kind: z.enum(RECORD_KINDS),
      value: amount,
      kit: z.string().nullable(),
      matchId: z.string(),
      player: PlayerSchema,
    }),
  ),
  kitKills: z.strictObject({
    kits: z.array(z.string()),
    rows: z.array(
      z.strictObject({ player: PlayerSchema, kills: z.array(count) }),
    ),
  }),
  /** Matches per length: under 1 min, 1 to 2, 2 to 3, 3 to 5, 5 to 8, over 8. */
  lengths: z.array(count).length(6),
  /** Matches with one, two, three, and four or more people. */
  playerCounts: z.array(count).length(4),
  endings: z.strictObject({ winner: count, draw: count, stopped: count }),
  /**
   * Of the won matches whose first kill is known, how many the side that drew
   * it went on to win. Null below twenty matches.
   */
  firstKill: z.strictObject({ matches: count, won: count }).nullable(),
  /** Every Pacific week from the first match to the last, by its Monday. */
  weeks: z.array(z.strictObject({ week: z.string(), matches: count })),
});
export type SearchAndDestroy = z.infer<typeof SearchAndDestroySchema>;

export const PlayerLookupSchema = z.strictObject({
  scoreboards: count,
  kits: z.array(z.strictObject({ kit: z.string(), matches: count })),
  maps: z.array(z.strictObject({ mapId: z.string(), matches: count })),
  perMatch: z.strictObject({
    kills: amount,
    assists: amount,
    damageDealt: amount,
    damageTaken: amount,
    timeAliveMs: amount,
  }),
});

export const KitsSchema = z.strictObject({
  scoreboards: count,
  kits: z.array(
    z.strictObject({
      kit: z.string(),
      matches: count,
      wins: count,
      kills: count,
      damageDealt: amount,
      /** Null for a kit that has not fired a shot. */
      accuracyPercent: amount.nullable(),
      best: PlayerSchema.nullable(),
    }),
  ),
  owned: z.array(PlayerValueSchema),
});
export type KitRow = z.infer<typeof KitsSchema>["kits"][number];

export const MapsSchema = z.strictObject({
  maps: z.array(
    z.strictObject({
      mapId: z.string(),
      matches: count,
      teamWins: z.array(z.strictObject({ team: z.string(), wins: count })),
      noWinner: count,
      averageDurationMs: count,
      killsPerMatch: amount,
      mostKills: z
        .strictObject({ player: PlayerSchema, kills: count })
        .nullable(),
    }),
  ),
});
export type MapRow = z.infer<typeof MapsSchema>["maps"][number];

export const MatchListSchema = z.strictObject({
  total: count,
  page: count,
  matches: z.array(MatchSummarySchema),
});

export const BotsSchema = z.strictObject({
  bots: z.array(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      matches: count,
      wins: count,
      kills: count,
      deaths: count,
      plants: count,
      defuses: count,
      rating: z.number(),
    }),
  ),
  playedWith: z.array(
    z.strictObject({ id: z.string(), name: z.string(), matches: count }),
  ),
});
export type BotRow = z.infer<typeof BotsSchema>["bots"][number];
