/**
 * The reads of one player's page. Each tab has its own, so a slow or failing
 * one leaves the rest of the page.
 */
import { z } from "zod";
import {
  ActivityGroupSchema,
  DayStringSchema,
  IsoTimestampSchema,
  NonNegFloatSchema,
  NonNegIntSchema,
  NullablePingSchema,
  PlatformSchema,
  PlayerHomeKindSchema,
  PlayerUuidSchema,
  SkinHashFieldSchema,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { CombatFeedRowSchema } from "@shepherdjerred/storm-stats/shared/gameplay-contract.ts";
import {
  HISTORY_PAGE_SIZE,
  PlayerHistoryResponseSchema,
} from "@shepherdjerred/storm-stats/shared/player-history.ts";
import { PlayerVisitSchema } from "./players-directory.ts";
import {
  CreativePlotSnapshotSchema,
  PlayerVanillaStatsSchema,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import {
  PlayerCombatSummarySchema,
  PlayerEconomyCardSchema,
  PlayerGameplayCardSchema,
  PlayerMinigamesCardSchema,
  PlayerProgressionCardSchema,
} from "@shepherdjerred/storm-stats/shared/player-contract.ts";

export const PLAYER_PAGE_SECTIONS = [
  "overview",
  "perks",
  "progress",
  "survival",
  "fighting",
  "trade",
  "games",
  "compare",
] as const;
export type PlayerPageSection = (typeof PLAYER_PAGE_SECTIONS)[number];

/** A player's name or id, then the section; without one, who they are. */
export function playerPagePath(
  idOrName: string,
  section?: PlayerPageSection,
): `/api/v1/${string}` {
  const base = `/api/v1/player-page/${encodeURIComponent(idOrName)}` as const;
  return section === undefined ? base : `${base}/${section}`;
}

export const PlayerPageHeaderSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  uuid: PlayerUuidSchema,
  name: z.string(),
  skinHash: SkinHashFieldSchema,
  nickname: z.string().nullable(),
  online: z.boolean(),
  afk: z.boolean(),
  firstSeenAt: IsoTimestampSchema,
  /** The end of their newest session; null when they have none. */
  lastSeenAt: IsoTimestampSchema.nullable(),
  group: ActivityGroupSchema.nullable(),
  rank: z.string(),
  platform: PlatformSchema,
  clientVersion: z.string(),
  home: z
    .strictObject({
      kind: PlayerHomeKindSchema,
      name: z.string().nullable(),
      role: z.string().nullable(),
      claims: NonNegIntSchema,
    })
    .nullable(),
  stormTier: NonNegIntSchema,
  discordLinked: z.boolean(),
});
export type PlayerPageHeader = z.infer<typeof PlayerPageHeaderSchema>;

/** A total and, among the players who still play, its place. */
const RankedSchema = z.strictObject({
  value: NonNegIntSchema,
  place: z.number().int().positive().nullable(),
});
export type Ranked = z.infer<typeof RankedSchema>;

export const PlayerPageOverviewSchema = z.strictObject({
  activeMs: RankedSchema,
  /** From Minecraft's own files, so all time. */
  blocksMined: RankedSchema.nullable(),
  mobsSlain: RankedSchema,
  stormAdvancements: RankedSchema.nullable(),
  days: z.array(
    z.strictObject({ day: DayStringSchema, hours: NonNegFloatSchema }),
  ),
  sessions: NonNegIntSchema,
  meanSessionMs: NonNegIntSchema,
  awayMs: NonNegIntSchema,
  pingAvgMs: NullablePingSchema,
  /** Best days and visits since records began; empty when there are none. */
  records: z.array(
    z.strictObject({
      kind: z.enum(["longestDay", "longestSession", "mostMobsDay"]),
      day: DayStringSchema,
      /** Milliseconds, or mobs for `mostMobsDay`. */
      value: NonNegIntSchema,
    }),
  ),
});
export type PlayerPageOverview = z.infer<typeof PlayerPageOverviewSchema>;

export const PlayerPagePerksSchema = z.strictObject({
  gameplay: PlayerGameplayCardSchema.pick({
    powerLevel: true,
    skills: true,
    tracks: true,
  }).nullable(),
  progression: PlayerProgressionCardSchema.pick({
    skillXp: true,
    primaryTrack: true,
  }).nullable(),
});
export type PlayerPagePerks = z.infer<typeof PlayerPagePerksSchema>;

export const PlayerPageProgressSchema = z.strictObject({
  questsCompleted: NonNegIntSchema.nullable(),
  progression: PlayerProgressionCardSchema.nullable(),
});
export type PlayerPageProgress = z.infer<typeof PlayerPageProgressSchema>;

export const PlayerPageSurvivalSchema = z.strictObject({
  vanilla: PlayerVanillaStatsSchema.nullable(),
  graves: PlayerEconomyCardSchema.pick({
    gravesCreated: true,
    gravesRecovered: true,
    gravesExpired: true,
  }),
});
export type PlayerPageSurvival = z.infer<typeof PlayerPageSurvivalSchema>;

export const PlayerPageFightingSchema = z.strictObject({
  combat: PlayerCombatSummarySchema.extend({
    // No fight says which world it was in.
    recentCombat: z.array(CombatFeedRowSchema.omit({ world: true })),
  }),
});
export type PlayerPageFighting = z.infer<typeof PlayerPageFightingSchema>;

export const PlayerPageTradeSchema = z.strictObject({
  wallet: PlayerGameplayCardSchema.pick({
    crystals: true,
    rwfCredits: true,
  }).nullable(),
  economy: PlayerEconomyCardSchema.extend({
    // What the table and its LiveMap link use. Not a plot's own name, which is
    // often another player's.
    creativePlots: z.array(
      CreativePlotSnapshotSchema.pick({
        plotX: true,
        plotZ: true,
        worldX: true,
        worldZ: true,
        biome: true,
        avgRating: true,
        ratingCount: true,
        trustedCount: true,
      }),
    ),
  }),
});
export type PlayerPageTrade = z.infer<typeof PlayerPageTradeSchema>;

export const PlayerPageGamesSchema = z.strictObject({
  record: PlayerGameplayCardSchema.pick({
    rwfMatches: true,
    rwfWins: true,
    rwfLosses: true,
    rwfKills: true,
    rwfDeaths: true,
    arenaBestWaves: true,
  }).nullable(),
  minigames: PlayerMinigamesCardSchema,
});
export type PlayerPageGames = z.infer<typeof PlayerPageGamesSchema>;

export const PlayerPageCompareSchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: z.string(),
  firstSeenAt: IsoTimestampSchema,
  lastSeenAt: IsoTimestampSchema.nullable(),
  online: z.boolean(),
  activeMs: NonNegIntSchema,
  sessions: NonNegIntSchema,
  longestSessionMs: NonNegIntSchema,
  meanSessionMs: NonNegIntSchema,
  pingAvgMs: NullablePingSchema,
  pvpKills: NonNegIntSchema,
  pvpDeaths: NonNegIntSchema,
  mobKills: NonNegIntSchema,
  powerLevel: NonNegIntSchema.nullable(),
  crystals: NonNegIntSchema.nullable(),
  questsCompleted: NonNegIntSchema.nullable(),
  rwfWins: NonNegIntSchema.nullable(),
});
export type PlayerPageCompare = z.infer<typeof PlayerPageCompareSchema>;

/** The session filters an address can carry. Others are ignored. */
export const VISIT_FILTERS = [
  "from",
  "to",
  "platform",
  "sort",
  "page",
] as const;

export function playerVisitsPath(
  idOrName: string,
  search: string,
): `/api/v1/${string}` {
  return `${playerPagePath(idOrName)}/sessions?${search}`;
}

export const PlayerPageSessionsSchema = PlayerHistoryResponseSchema.extend({
  sessions: z.array(PlayerVisitSchema).max(HISTORY_PAGE_SIZE),
});
export type PlayerPageSessions = z.infer<typeof PlayerPageSessionsSchema>;
