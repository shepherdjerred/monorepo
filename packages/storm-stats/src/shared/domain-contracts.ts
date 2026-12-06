import { z } from "zod";
import {
  IsoTimestampSchema,
  NonNegFloatSchema,
  NonNegIntSchema,
  PercentSchema,
  PlayerHomeKindSchema,
  PlayerUuidSchema,
} from "./contract.ts";
import {
  ArenaRunModeSchema,
  CreativePlotSnapshotSchema,
  EconomyFlowSnapshotSchema,
  RwfBotSnapshotSchema,
  RwfMapSnapshotSchema,
  RwfMatchPlayerSchema,
  ServerHealthSnapshotSchema,
  ShopMarketSnapshotSchema,
  StargateNetworkSnapshotSchema,
  TownSummarySnapshotSchema,
} from "./ingest-domain-schemas.ts";
import {
  AdvancementFeedItemSchema,
  ShardUpgradeFeedItemSchema,
} from "./player-contract.ts";

export const VanillaLeaderEntrySchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: z.string(),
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
      spellCastsTotal: NonNegIntSchema,
      spellsUnlocked: NonNegIntSchema,
      spellFociCount: NonNegIntSchema,
    }),
  ),
  questLeaders: z.array(
    z.strictObject({
      uuid: PlayerUuidSchema,
      name: z.string(),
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
      crystals: NonNegIntSchema,
      rwfCredits: NonNegIntSchema,
      townName: z.string().nullable(),
      townKind: PlayerHomeKindSchema.nullable(),
    }),
  ),
  shopMarket: ShopMarketSnapshotSchema,
  towns: z.array(TownSummarySnapshotSchema),
  stargateNetworks: z.array(StargateNetworkSnapshotSchema),
  creativePlots: z.array(CreativePlotSnapshotSchema),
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
      runs: NonNegIntSchema,
      xp: NonNegIntSchema,
      bestEvent: z.string().nullable(),
    }),
  ),
});
export type MinigamesOverviewResponse = z.infer<
  typeof MinigamesOverviewResponseSchema
>;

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
  players: z.array(RwfMatchPlayerSchema),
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
