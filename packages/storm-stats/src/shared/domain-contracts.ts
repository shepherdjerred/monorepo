import { z } from "zod";
import {
  IsoTimestampSchema,
  NonNegFloatSchema,
  NonNegIntSchema,
  PercentSchema,
  PlayerHomeKindSchema,
  PlayerUuidSchema,
  SkinHashFieldSchema,
} from "./contract.ts";
import {
  ArenaRunModeSchema,
  EconomyFlowSnapshotSchema,
  RwfBotSnapshotSchema,
  RwfMapSnapshotSchema,
  RwfMatchPlayerSchema,
  SeasonalActiveEventSnapshotSchema,
  SeasonalActivitySnapshotSchema,
  SeasonalStandingSnapshotSchema,
  SeasonalUpcomingEventSnapshotSchema,
  ServerHealthSnapshotSchema,
  ShopMarketSnapshotSchema,
  ShopMerchantSnapshotSchema,
  StargateNetworkSnapshotSchema,
  TownSummarySnapshotSchema,
} from "./ingest-domain-schemas.ts";
import { simulationSampleFields } from "./simulation-sample-fields.ts";
import {
  AdvancementFeedItemSchema,
  CreativePlotViewSchema,
  ShardUpgradeFeedItemSchema,
} from "./player-contract.ts";

export const VanillaLeaderEntrySchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: z.string(),
  skinHash: SkinHashFieldSchema,
  value: NonNegFloatSchema,
});
export type VanillaLeaderEntry = z.infer<typeof VanillaLeaderEntrySchema>;

export const ProgressionOverviewResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  kpis: z.strictObject({
    totalAdvancementsUnlocked: NonNegIntSchema,
    totalShardUpgrades: NonNegIntSchema,
    stormVForged: NonNegIntSchema,
    totalSpellCasts: NonNegIntSchema,
    totalQuestPoints: NonNegIntSchema,
    totalBlocksMined: NonNegIntSchema,
  }),
  advancementTabSummary: z.array(
    z.strictObject({
      tab: z.string(),
      playersWithProgress: NonNegIntSchema,
      avgUnlocked: NonNegFloatSchema,
      totalUnlocked: NonNegIntSchema,
    }),
  ),
  advancementLeaders: z.array(
    z.strictObject({
      uuid: PlayerUuidSchema,
      name: z.string(),
      skinHash: SkinHashFieldSchema,
      stormCount: NonNegIntSchema,
      vanillaCount: NonNegIntSchema,
      totalCount: NonNegIntSchema,
    }),
  ),
  recentAdvancements: z.array(AdvancementFeedItemSchema),
  skillsByCategory: z.record(
    z.string(),
    z.array(
      z.strictObject({
        uuid: PlayerUuidSchema,
        name: z.string(),
        skinHash: SkinHashFieldSchema,
        level: NonNegIntSchema,
        xp: NonNegIntSchema,
      }),
    ),
  ),
  trackDistribution: z.array(
    z.strictObject({
      track: z.string(),
      players: NonNegIntSchema,
      tierVCount: NonNegIntSchema,
      primaryCount: NonNegIntSchema,
    }),
  ),
  trackMasters: z.array(
    z.strictObject({
      uuid: PlayerUuidSchema,
      name: z.string(),
      skinHash: SkinHashFieldSchema,
      primaryTrack: z.string().nullable(),
      totalTrackLevels: NonNegIntSchema,
      tracks: z.record(z.string(), NonNegIntSchema),
    }),
  ),
  shardHallOfFame: z.array(ShardUpgradeFeedItemSchema),
  shardTierCounts: z.array(
    z.strictObject({
      tier: NonNegIntSchema,
      upgraded: NonNegIntSchema,
      failed: NonNegIntSchema,
      shattered: NonNegIntSchema,
    }),
  ),
  topSpells: z.array(
    z.strictObject({
      spell: z.string(),
      totalCasts: NonNegIntSchema,
      uniqueCasters: NonNegIntSchema,
    }),
  ),
  topSpellcasters: z.array(
    z.strictObject({
      uuid: PlayerUuidSchema,
      name: z.string(),
      skinHash: SkinHashFieldSchema,
      spellCastsTotal: NonNegIntSchema,
      spellsUnlocked: NonNegIntSchema,
      spellFociCount: NonNegIntSchema,
    }),
  ),
  questLeaders: z.array(
    z.strictObject({
      uuid: PlayerUuidSchema,
      name: z.string(),
      skinHash: SkinHashFieldSchema,
      questsCompleted: NonNegIntSchema,
      questPoints: NonNegIntSchema,
      collectionsCount: NonNegIntSchema,
      dailyBounties: NonNegIntSchema,
      weeklyBounties: NonNegIntSchema,
    }),
  ),
  vanillaLeaders: z.strictObject({
    blocksMined: z.array(VanillaLeaderEntrySchema),
    oresMined: z.array(VanillaLeaderEntrySchema),
    elytraKm: z.array(VanillaLeaderEntrySchema),
    fishCaught: z.array(VanillaLeaderEntrySchema),
    villagerTrades: z.array(VanillaLeaderEntrySchema),
  }),
});
export type ProgressionOverviewResponse = z.infer<
  typeof ProgressionOverviewResponseSchema
>;

/** A shop merchant as the site serves it: the snapshot plus their skin. */
export const ShopMerchantViewSchema = z.strictObject({
  ...ShopMerchantSnapshotSchema.shape,
  skinHash: SkinHashFieldSchema,
});
export type ShopMerchantView = z.infer<typeof ShopMerchantViewSchema>;

export const ShopMarketViewSchema = z.strictObject({
  ...ShopMarketSnapshotSchema.shape,
  topMerchants: z.array(ShopMerchantViewSchema).max(100),
});
export type ShopMarketView = z.infer<typeof ShopMarketViewSchema>;

export const EconomyOverviewResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  supply: z.strictObject({
    totalPlayerCrystals: NonNegIntSchema,
    totalTownCrystals: NonNegIntSchema,
    totalRwfCredits: NonNegIntSchema,
    activeChestShops: NonNegIntSchema,
    totalTowns: NonNegIntSchema,
    totalCamps: NonNegIntSchema,
    totalCreativePlots: NonNegIntSchema,
    totalStargates: NonNegIntSchema,
  }),
  dailyFlows: z.array(EconomyFlowSnapshotSchema),
  baltop: z.array(
    z.strictObject({
      uuid: PlayerUuidSchema,
      name: z.string(),
      skinHash: SkinHashFieldSchema,
      crystals: NonNegIntSchema,
      rwfCredits: NonNegIntSchema,
      townName: z.string().nullable(),
      townKind: PlayerHomeKindSchema.nullable(),
    }),
  ),
  shopMarket: ShopMarketViewSchema,
  towns: z.array(TownSummarySnapshotSchema),
  stargateNetworks: z.array(StargateNetworkSnapshotSchema),
  creativePlots: z.array(CreativePlotViewSchema),
});
export type EconomyOverviewResponse = z.infer<
  typeof EconomyOverviewResponseSchema
>;

export const MinigamesOverviewResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  rwfKpis: z.strictObject({
    totalMatches: NonNegIntSchema,
    totalKills: NonNegIntSchema,
    totalArms: NonNegIntSchema,
    totalDefuses: NonNegIntSchema,
    uniquePlayers: NonNegIntSchema,
    activeMatches: NonNegIntSchema,
  }),
  rwfLeaders: z.array(
    z.strictObject({
      uuid: PlayerUuidSchema,
      name: z.string(),
      skinHash: SkinHashFieldSchema,
      matches: NonNegIntSchema,
      wins: NonNegIntSchema,
      losses: NonNegIntSchema,
      winRate: PercentSchema,
      kills: NonNegIntSchema,
      assists: NonNegIntSchema,
      deaths: NonNegIntSchema,
      kdr: NonNegFloatSchema,
      winStreak: NonNegIntSchema,
      bestWinStreak: NonNegIntSchema,
      bestKillstreak: NonNegIntSchema,
      arms: NonNegIntSchema,
      defuses: NonNegIntSchema,
      explosions: NonNegIntSchema,
      damageDealt: NonNegFloatSchema,
      accuracyPercent: PercentSchema,
      kitsOwned: NonNegIntSchema,
    }),
  ),
  rwfKits: z.array(
    z.strictObject({
      kit: z.string(),
      matches: NonNegIntSchema,
      wins: NonNegIntSchema,
      winRate: PercentSchema,
      kills: NonNegIntSchema,
      assists: NonNegIntSchema,
      deaths: NonNegIntSchema,
      kdr: NonNegFloatSchema,
      uniquePlayers: NonNegIntSchema,
    }),
  ),
  rwfMaps: z.array(RwfMapSnapshotSchema),
  rwfRecentMatches: z.array(
    z.strictObject({
      matchId: z.string(),
      mapId: z.string(),
      startedAt: IsoTimestampSchema,
      endedAt: IsoTimestampSchema,
      durationMs: NonNegIntSchema,
      winnerTeam: z.string().nullable(),
      endReason: z.string(),
      humansCount: NonNegIntSchema,
      botsCount: NonNegIntSchema,
      mvpName: z.string().nullable(),
      mvpKills: NonNegIntSchema,
    }),
  ),
  rwfBots: z.array(RwfBotSnapshotSchema),
  arenaKpis: z.strictObject({
    totalRuns: NonNegIntSchema,
    totalVictories: NonNegIntSchema,
    highestWave: NonNegIntSchema,
    totalVaultsClaimed: NonNegIntSchema,
    activeRuns: NonNegIntSchema,
  }),
  arenaLeaders: z.array(
    z.strictObject({
      arena: z.string(),
      uuid: PlayerUuidSchema,
      name: z.string(),
      skinHash: SkinHashFieldSchema,
      bestWave: NonNegIntSchema,
      runs: NonNegIntSchema,
      victories: NonNegIntSchema,
      vaultsClaimed: NonNegIntSchema,
      favoriteClass: z.string().nullable(),
    }),
  ),
  arenaRecentRuns: z.array(
    z.strictObject({
      runId: z.string(),
      arenaId: z.string(),
      mode: ArenaRunModeSchema,
      startedAt: IsoTimestampSchema,
      endedAt: IsoTimestampSchema,
      wavesCleared: NonNegIntSchema,
      victory: z.boolean(),
      ominousTier: NonNegIntSchema,
      playerCount: NonNegIntSchema,
    }),
  ),
  survivalArenaLeaders: z.array(
    z.strictObject({
      arenaId: z.string(),
      uuid: PlayerUuidSchema,
      name: z.string(),
      skinHash: SkinHashFieldSchema,
      runs: NonNegIntSchema,
      xp: NonNegIntSchema,
      bestEvent: z.string().nullable(),
    }),
  ),
});
export type MinigamesOverviewResponse = z.infer<
  typeof MinigamesOverviewResponseSchema
>;

/** A match participant as the site serves it (null uuid = bot, no skin). */
export const RwfMatchPlayerViewSchema = z.strictObject({
  ...RwfMatchPlayerSchema.shape,
  skinHash: SkinHashFieldSchema,
});
export type RwfMatchPlayerView = z.infer<typeof RwfMatchPlayerViewSchema>;

export const RwfMatchDetailResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  matchId: z.string(),
  mapId: z.string(),
  startedAt: IsoTimestampSchema,
  endedAt: IsoTimestampSchema,
  durationMs: NonNegIntSchema,
  winnerTeam: z.string().nullable(),
  endReason: z.string(),
  humansCount: NonNegIntSchema,
  botsCount: NonNegIntSchema,
  players: z.array(RwfMatchPlayerViewSchema),
});
export type RwfMatchDetailResponse = z.infer<
  typeof RwfMatchDetailResponseSchema
>;

export const SERVER_HEALTH_WINDOWS = ["24h", "7d", "30d"] as const;
export type ServerHealthWindow = (typeof SERVER_HEALTH_WINDOWS)[number];
export const ServerHealthWindowSchema = z.enum(SERVER_HEALTH_WINDOWS);

export const ServerHealthDetailSchema = z.strictObject({
  ...ServerHealthSnapshotSchema.shape,
  capturedAt: IsoTimestampSchema,
});
export type ServerHealthDetail = z.infer<typeof ServerHealthDetailSchema>;

export const ServerHealthSamplePointSchema = z.strictObject({
  capturedAt: IsoTimestampSchema,
  tps1m: NonNegFloatSchema,
  tps5m: NonNegFloatSchema,
  tps15m: NonNegFloatSchema,
  msptAvg: NonNegFloatSchema,
  msptP95: NonNegFloatSchema,
  msptMax: NonNegFloatSchema,
  heapUsedMb: NonNegIntSchema,
  heapMaxMb: NonNegIntSchema,
  loadedChunks: NonNegIntSchema,
  entities: NonNegIntSchema,
  onlinePlayers: NonNegIntSchema,
  activeBots: NonNegIntSchema,
  ...simulationSampleFields,
});
export type ServerHealthSamplePoint = z.infer<
  typeof ServerHealthSamplePointSchema
>;

export const ServerHealthResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  window: ServerHealthWindowSchema,
  latest: ServerHealthDetailSchema.nullable(),
  series: z.array(ServerHealthSamplePointSchema),
});
export type ServerHealthResponse = z.infer<typeof ServerHealthResponseSchema>;

export const SeasonalStandingViewSchema = z.strictObject({
  ...SeasonalStandingSnapshotSchema.shape,
  skinHash: SkinHashFieldSchema,
});
export type SeasonalStandingView = z.infer<typeof SeasonalStandingViewSchema>;

export const SeasonalActivityViewSchema = z.strictObject({
  ...SeasonalActivitySnapshotSchema.shape,
  leaders: z.array(SeasonalStandingViewSchema),
});
export type SeasonalActivityView = z.infer<typeof SeasonalActivityViewSchema>;

export const SeasonalActiveEventViewSchema = z.strictObject({
  ...SeasonalActiveEventSnapshotSchema.shape,
  activities: z.array(SeasonalActivityViewSchema),
});
export type SeasonalActiveEventView = z.infer<
  typeof SeasonalActiveEventViewSchema
>;

export const SeasonalSnapshotViewSchema = z.strictObject({
  capturedAt: IsoTimestampSchema,
  timeZone: z.string(),
  activeEvents: z.array(SeasonalActiveEventViewSchema),
  upcomingEvents: z.array(SeasonalUpcomingEventSnapshotSchema),
});
export type SeasonalSnapshotView = z.infer<typeof SeasonalSnapshotViewSchema>;

export const SeasonalOverviewResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  snapshot: SeasonalSnapshotViewSchema.nullable(),
});
export type SeasonalOverviewResponse = z.infer<
  typeof SeasonalOverviewResponseSchema
>;
