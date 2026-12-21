import { z } from "zod";
import {
  BoundedNameSchema,
  DayStringSchema,
  IsoTimestampSchema,
  NonNegFloatSchema,
  NonNegIntSchema,
  NonNegativeMsSchema,
  PlayerUuidSchema,
} from "./contract.ts";
import {
  simulationCapFields,
  simulationSampleFields,
} from "./simulation-sample-fields.ts";

export const TOWN_KINDS = ["town", "camp", "heritage"] as const;
export type TownKind = (typeof TOWN_KINDS)[number];
export const TownKindSchema = z.enum(TOWN_KINDS);

export const SHARD_OUTCOMES = ["upgraded", "failed", "shattered"] as const;
export type ShardOutcome = (typeof SHARD_OUTCOMES)[number];
export const ShardOutcomeSchema = z.enum(SHARD_OUTCOMES);

export const ARENA_RUN_MODES = ["classic", "survival"] as const;
export type ArenaRunMode = (typeof ARENA_RUN_MODES)[number];
export const ArenaRunModeSchema = z.enum(ARENA_RUN_MODES);

export const ADVANCEMENT_NAMESPACES = ["thestorm", "minecraft"] as const;
export type AdvancementNamespace = (typeof ADVANCEMENT_NAMESPACES)[number];
export const AdvancementNamespaceSchema = z.enum(ADVANCEMENT_NAMESPACES);

export const ADVANCEMENT_TABS = [
  "a_survival",
  "b_tracks",
  "c_skills",
  "d_spells",
  "e_arena",
  "f_search",
  "vanilla",
] as const;
export type AdvancementTab = (typeof ADVANCEMENT_TABS)[number];
export const AdvancementTabSchema = z.enum(ADVANCEMENT_TABS);

export const RwfMatchPlayerSchema = z.strictObject({
  uuid: PlayerUuidSchema.nullable(),
  name: BoundedNameSchema,
  team: z.string().min(1).max(32),
  kit: z.string().min(1).max(64).nullable(),
  outcome: z.string().min(1).max(32),
  kills: NonNegIntSchema,
  deaths: NonNegIntSchema,
  assists: NonNegIntSchema,
  damageDealt: NonNegFloatSchema,
  damageTaken: NonNegFloatSchema,
  arms: NonNegIntSchema,
  defuses: NonNegIntSchema,
  explosions: NonNegIntSchema,
  streaksEarned: NonNegIntSchema,
  abilityUses: NonNegIntSchema,
  shotsFired: NonNegIntSchema,
  shotsHit: NonNegIntSchema,
  steaks: NonNegIntSchema,
  timeAliveMs: NonNegativeMsSchema,
  creditsPaid: NonNegIntSchema,
});
export type RwfMatchPlayer = z.infer<typeof RwfMatchPlayerSchema>;

export const ArenaRunPlayerSchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: BoundedNameSchema,
  arenaClass: z.string().min(1).max(64).nullable(),
  kills: NonNegIntSchema,
  deaths: NonNegIntSchema,
  crystalsEarned: NonNegIntSchema,
  vaultsClaimed: NonNegIntSchema,
  survivalXp: NonNegIntSchema,
});
export type ArenaRunPlayer = z.infer<typeof ArenaRunPlayerSchema>;

export const PlayerProgressionSnapshotSchema = z.strictObject({
  skillXp: z.record(z.string().min(1).max(40), NonNegIntSchema),
  primaryTrack: z.string().min(1).max(40).nullable(),
  highestStormTier: NonNegIntSchema,
  discordLinked: z.boolean(),
  pvpOptIn: z.boolean(),
  questPoints: NonNegIntSchema,
  questCollections: NonNegIntSchema,
  questReputations: z.record(z.string().min(1).max(64), z.number().int()),
  dailyBountiesCompleted: NonNegIntSchema,
  weeklyBountiesCompleted: NonNegIntSchema,
  spellCastsTotal: NonNegIntSchema,
  spellsUnlocked: NonNegIntSchema,
  spellFociCount: NonNegIntSchema,
  spellCastBreakdown: z.record(z.string().min(1).max(80), NonNegIntSchema),
  advancementsStormCount: NonNegIntSchema,
  advancementsVanillaCount: NonNegIntSchema,
  advancementsByTab: z.record(z.string().min(1).max(40), NonNegIntSchema),
  highestMobLevelSlain: NonNegIntSchema,
});
export type PlayerProgressionSnapshot = z.infer<
  typeof PlayerProgressionSnapshotSchema
>;

export const PlayerRwfKitSchema = z.strictObject({
  kit: z.string().min(1).max(64),
  matches: NonNegIntSchema,
  wins: NonNegIntSchema,
  losses: NonNegIntSchema,
  kills: NonNegIntSchema,
  assists: NonNegIntSchema,
  deaths: NonNegIntSchema,
  bestStreak: NonNegIntSchema,
  timeMs: NonNegativeMsSchema,
});
export type PlayerRwfKit = z.infer<typeof PlayerRwfKitSchema>;

export const PlayerBotBondSchema = z.strictObject({
  personalityId: z.string().min(1).max(64),
  botName: BoundedNameSchema,
  level: NonNegIntSchema,
  points: NonNegIntSchema,
  matchesTogether: NonNegIntSchema,
  winsTogether: NonNegIntSchema,
  matchesAgainst: NonNegIntSchema,
  clutchSaves: NonNegIntSchema,
  coObjectives: NonNegIntSchema,
});
export type PlayerBotBond = z.infer<typeof PlayerBotBondSchema>;

export const PlayerRwfDetailSnapshotSchema = z.strictObject({
  assists: NonNegIntSchema,
  suicides: NonNegIntSchema,
  winStreak: NonNegIntSchema,
  bestWinStreak: NonNegIntSchema,
  bestKillstreak: NonNegIntSchema,
  timeMs: NonNegativeMsSchema,
  steaks: NonNegIntSchema,
  arms: NonNegIntSchema,
  defuses: NonNegIntSchema,
  explosions: NonNegIntSchema,
  damageDealt: NonNegFloatSchema,
  shotsFired: NonNegIntSchema,
  shotsHit: NonNegIntSchema,
  kitsOwned: NonNegIntSchema,
  kitStats: z.array(PlayerRwfKitSchema).max(64),
  topBonds: z.array(PlayerBotBondSchema).max(32),
});
export type PlayerRwfDetailSnapshot = z.infer<
  typeof PlayerRwfDetailSnapshotSchema
>;
export type PlayerRwfDetail = PlayerRwfDetailSnapshot;
export const PlayerRwfDetailSchema = PlayerRwfDetailSnapshotSchema;

export const SurvivalArenaProgressSchema = z.strictObject({
  arenaId: z.string().min(1).max(80),
  runs: NonNegIntSchema,
  xp: NonNegIntSchema,
  bestEvent: z.string().min(1).max(80).nullable(),
});
export type SurvivalArenaProgress = z.infer<typeof SurvivalArenaProgressSchema>;

export const PlayerArenaDetailSnapshotSchema = z.strictObject({
  runs: NonNegIntSchema,
  victories: NonNegIntSchema,
  vaultsClaimed: NonNegIntSchema,
  favoriteClass: z.string().min(1).max(64).nullable(),
  survivalProgress: z.array(SurvivalArenaProgressSchema).max(32),
});
export type PlayerArenaDetailSnapshot = z.infer<
  typeof PlayerArenaDetailSnapshotSchema
>;
export type PlayerArenaDetail = PlayerArenaDetailSnapshot;
export const PlayerArenaDetailSchema = PlayerArenaDetailSnapshotSchema;

export const PlayerVanillaStatsSchema = z.strictObject({
  blocksMined: NonNegIntSchema,
  oresMined: NonNegIntSchema,
  blocksPlaced: NonNegIntSchema,
  itemsCrafted: NonNegIntSchema,
  distanceWalkCm: NonNegIntSchema,
  distanceSprintCm: NonNegIntSchema,
  distanceBoatCm: NonNegIntSchema,
  distanceElytraCm: NonNegIntSchema,
  distanceHorseCm: NonNegIntSchema,
  damageDealt: NonNegFloatSchema,
  damageTaken: NonNegFloatSchema,
  damageBlocked: NonNegFloatSchema,
  timeSinceDeathTicks: NonNegIntSchema,
  mobKillsVanilla: NonNegIntSchema,
  bossesSlain: z.record(z.string().min(1).max(64), NonNegIntSchema),
  raidsWon: NonNegIntSchema,
  fishCaught: NonNegIntSchema,
  animalsBred: NonNegIntSchema,
  villagerTrades: NonNegIntSchema,
  chestsOpened: NonNegIntSchema,
  playTicks: NonNegIntSchema,
});
export type PlayerVanillaStats = z.infer<typeof PlayerVanillaStatsSchema>;

export const PlayerWorldExtrasSchema = z.strictObject({
  homesCount: NonNegIntSchema,
  gravesCreated: NonNegIntSchema,
  gravesRecovered: NonNegIntSchema,
  gravesExpired: NonNegIntSchema,
  depositBanksCount: NonNegIntSchema,
  chestShopsOwned: NonNegIntSchema,
  marketParcelsOwned: NonNegIntSchema,
  stargateCount: NonNegIntSchema,
});
export type PlayerWorldExtras = z.infer<typeof PlayerWorldExtrasSchema>;

/** Lifetime vanilla-statistic counts for the new-player journey (picked up / crafted / used). */
export const PlayerResourcesSchema = z.strictObject({
  food: NonNegIntSchema,
  logs: NonNegIntSchema,
  craftingTables: NonNegIntSchema,
  cobblestone: NonNegIntSchema,
  stonePickaxes: NonNegIntSchema,
  coal: NonNegIntSchema,
  iron: NonNegIntSchema,
  ironSmelted: NonNegIntSchema,
  ironPickaxes: NonNegIntSchema,
  diamonds: NonNegIntSchema,
  bedSleeps: NonNegIntSchema,
  interactions: NonNegIntSchema,
});
export type PlayerResources = z.infer<typeof PlayerResourcesSchema>;

/**
 * Spawn Town departure tracking. A non-null object means the server tracks this
 * player; `leftSpawnAt` is the first time they were seen in a survival world
 * outside Spawn Town (null while they have not left yet).
 */
export const PlayerJourneySchema = z.strictObject({
  leftSpawnAt: IsoTimestampSchema.nullable(),
});
export type PlayerJourney = z.infer<typeof PlayerJourneySchema>;

export const TownSummarySnapshotSchema = z.strictObject({
  name: z.string().min(1).max(80),
  members: NonNegIntSchema,
  claims: NonNegIntSchema,
  kind: TownKindSchema,
  governorLevel: NonNegIntSchema,
  treasury: NonNegIntSchema,
  createdAt: IsoTimestampSchema.nullable(),
  ownerName: BoundedNameSchema.nullable(),
  homeWorld: z.string().min(1).max(64).nullable(),
  homeX: z.number().int().nullable(),
  homeZ: z.number().int().nullable(),
  activeLeases: NonNegIntSchema,
  stargates: NonNegIntSchema,
});
export type TownSummarySnapshot = z.infer<typeof TownSummarySnapshotSchema>;

export const WorldHealthSnapshotSchema = z.strictObject({
  world: z.string().min(1).max(64),
  players: NonNegIntSchema,
  loadedChunks: NonNegIntSchema,
  entities: NonNegIntSchema,
  dayTime: NonNegIntSchema,
  raining: z.boolean(),
  thundering: z.boolean(),
  ...simulationCapFields,
});
export type WorldHealthSnapshot = z.infer<typeof WorldHealthSnapshotSchema>;

export const ServerHealthSnapshotSchema = z.strictObject({
  tps1m: NonNegFloatSchema,
  tps5m: NonNegFloatSchema,
  tps15m: NonNegFloatSchema,
  msptAvg: NonNegFloatSchema,
  msptP95: NonNegFloatSchema,
  msptMax: NonNegFloatSchema,
  heapUsedMb: NonNegIntSchema,
  heapMaxMb: NonNegIntSchema,
  activeBots: NonNegIntSchema,
  activeRwfMatches: NonNegIntSchema,
  activeArenaRuns: NonNegIntSchema,
  windmillRaining: z.boolean(),
  windmillThundering: z.boolean(),
  moonPhase: z.number().int().min(0).max(7),
  worlds: z.array(WorldHealthSnapshotSchema).max(64),
  ...simulationSampleFields,
});
export type ServerHealthSnapshot = z.infer<typeof ServerHealthSnapshotSchema>;

export const EconomyFlowSnapshotSchema = z.strictObject({
  day: DayStringSchema,
  reason: z.string().min(1).max(80),
  inflows: NonNegIntSchema,
  outflows: NonNegIntSchema,
  net: z.number().int(),
});
export type EconomyFlowSnapshot = z.infer<typeof EconomyFlowSnapshotSchema>;

export const EconomySummarySnapshotSchema = z.strictObject({
  totalPlayerCrystals: NonNegIntSchema,
  totalTownCrystals: NonNegIntSchema,
  totalRwfCredits: NonNegIntSchema,
  activeChestShops: NonNegIntSchema,
  dailyFlows: z.array(EconomyFlowSnapshotSchema).max(500),
});
export type EconomySummarySnapshot = z.infer<
  typeof EconomySummarySnapshotSchema
>;

export const ShopMarketItemSnapshotSchema = z.strictObject({
  material: z.string().min(1).max(80),
  trades: NonNegIntSchema,
  quantity: NonNegIntSchema,
  volume: NonNegIntSchema,
  avgPrice: NonNegFloatSchema,
  buyCount: NonNegIntSchema,
  sellCount: NonNegIntSchema,
});
export type ShopMarketItemSnapshot = z.infer<
  typeof ShopMarketItemSnapshotSchema
>;

export const ShopMerchantSnapshotSchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: BoundedNameSchema,
  shopsCount: NonNegIntSchema,
  trades: NonNegIntSchema,
  revenue: NonNegIntSchema,
});
export type ShopMerchantSnapshot = z.infer<typeof ShopMerchantSnapshotSchema>;

export const ShopMarketSnapshotSchema = z.strictObject({
  windowDays: z.number().int().min(1).max(365),
  activeChestShops: NonNegIntSchema,
  totalTrades: NonNegIntSchema,
  totalVolume: NonNegIntSchema,
  topItems: z.array(ShopMarketItemSnapshotSchema).max(100),
  topMerchants: z.array(ShopMerchantSnapshotSchema).max(100),
});
export type ShopMarketSnapshot = z.infer<typeof ShopMarketSnapshotSchema>;

export const CreativePlotSnapshotSchema = z.strictObject({
  plotX: z.number().int(),
  plotZ: z.number().int(),
  ownerUuid: PlayerUuidSchema,
  ownerName: BoundedNameSchema,
  name: z.string().max(120).nullable(),
  description: z.string().max(500).nullable(),
  biome: z.string().min(1).max(80).nullable(),
  worldX: z.number().int(),
  worldZ: z.number().int(),
  avgRating: NonNegFloatSchema.nullable(),
  ratingCount: NonNegIntSchema,
  trustedCount: NonNegIntSchema,
});
export type CreativePlotSnapshot = z.infer<typeof CreativePlotSnapshotSchema>;
export type CreativePlot = CreativePlotSnapshot;

export const StargateNetworkSnapshotSchema = z.strictObject({
  name: z.string().min(1).max(80),
  kind: z.string().min(1).max(40),
  ownerName: BoundedNameSchema.nullable(),
  townName: z.string().min(1).max(80).nullable(),
  gateCount: NonNegIntSchema,
});
export type StargateNetworkSnapshot = z.infer<
  typeof StargateNetworkSnapshotSchema
>;

export const RwfBotSnapshotSchema = z.strictObject({
  personalityId: z.string().min(1).max(64),
  displayName: BoundedNameSchema,
  matches: NonNegIntSchema,
  wins: NonNegIntSchema,
  kills: NonNegIntSchema,
  deaths: NonNegIntSchema,
  plants: NonNegIntSchema,
  defuses: NonNegIntSchema,
  mu: z.number(),
  sigma: NonNegFloatSchema,
});
export type RwfBotSnapshot = z.infer<typeof RwfBotSnapshotSchema>;

export const RwfMapSnapshotSchema = z.strictObject({
  mapId: z.string().min(1).max(80),
  matches: NonNegIntSchema,
  redWins: NonNegIntSchema,
  blueWins: NonNegIntSchema,
  draws: NonNegIntSchema,
  avgDurationMs: NonNegativeMsSchema,
  totalKills: NonNegIntSchema,
  totalArms: NonNegIntSchema,
  totalDefuses: NonNegIntSchema,
});
export type RwfMapSnapshot = z.infer<typeof RwfMapSnapshotSchema>;

export const SeasonalStandingSnapshotSchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: BoundedNameSchema,
  value: NonNegIntSchema,
});
export type SeasonalStandingSnapshot = z.infer<
  typeof SeasonalStandingSnapshotSchema
>;

export const SeasonalActivitySnapshotSchema = z.strictObject({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
  kind: z.string().min(1).max(40),
  total: NonNegIntSchema,
  target: NonNegIntSchema,
  participants: NonNegIntSchema,
  leaders: z.array(SeasonalStandingSnapshotSchema).max(50),
});
export type SeasonalActivitySnapshot = z.infer<
  typeof SeasonalActivitySnapshotSchema
>;

export const SeasonalActiveEventSnapshotSchema = z.strictObject({
  id: z.string().min(1).max(80),
  title: z.string().min(1).max(120),
  theme: z.string().min(1).max(80),
  currency: z.string().min(1).max(80),
  firstDay: DayStringSchema,
  lastDay: DayStringSchema,
  inGracePeriod: z.boolean(),
  activities: z.array(SeasonalActivitySnapshotSchema).max(32),
});
export type SeasonalActiveEventSnapshot = z.infer<
  typeof SeasonalActiveEventSnapshotSchema
>;

export const SeasonalUpcomingEventSnapshotSchema = z.strictObject({
  id: z.string().min(1).max(80),
  title: z.string().min(1).max(120),
  firstDay: DayStringSchema,
  lastDay: DayStringSchema,
});
export type SeasonalUpcomingEventSnapshot = z.infer<
  typeof SeasonalUpcomingEventSnapshotSchema
>;

export const SeasonalSnapshotSchema = z.strictObject({
  timeZone: z.string().min(1).max(80),
  activeEvents: z.array(SeasonalActiveEventSnapshotSchema).max(16),
  upcomingEvents: z.array(SeasonalUpcomingEventSnapshotSchema).max(16),
});
export type SeasonalSnapshot = z.infer<typeof SeasonalSnapshotSchema>;

export const DomainSnapshotsSchema = z.strictObject({
  capturedAt: IsoTimestampSchema,
  shopMarket: ShopMarketSnapshotSchema.nullable(),
  creativePlots: z.array(CreativePlotSnapshotSchema).max(500).nullable(),
  stargateNetworks: z.array(StargateNetworkSnapshotSchema).max(200).nullable(),
  rwfBots: z.array(RwfBotSnapshotSchema).max(100).nullable(),
  rwfMaps: z.array(RwfMapSnapshotSchema).max(100).nullable(),
  seasonal: SeasonalSnapshotSchema.nullish(),
});
export type DomainSnapshots = z.infer<typeof DomainSnapshotsSchema>;
