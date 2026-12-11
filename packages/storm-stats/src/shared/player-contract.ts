import { z } from "zod";
import {
  ActivityGroupSchema,
  DayStringSchema,
  GameModeSchema,
  IsoTimestampSchema,
  ModeShareSchema,
  NonNegFloatSchema,
  NonNegIntSchema,
  NullablePingSchema,
  PlatformSchema,
  PlayerHomeKindSchema,
  PlayerUuidSchema,
  SessionSummarySchema,
  SkinHashFieldSchema,
  UuidSchema,
  WorldBucketSchema,
  WorldShareSchema,
} from "./contract.ts";
import { CombatFeedRowSchema, WeaponStatSchema } from "./gameplay-contract.ts";
import {
  AdvancementNamespaceSchema,
  AdvancementTabSchema,
  ArenaRunModeSchema,
  CreativePlotSnapshotSchema,
  PlayerArenaDetailSchema,
  PlayerRwfDetailSchema,
  PlayerVanillaStatsSchema,
  ShardOutcomeSchema,
} from "./ingest-domain-schemas.ts";

/** A claimed Creative plot as the site serves it: the snapshot plus the owner's skin. */
export const CreativePlotViewSchema = z.strictObject({
  ...CreativePlotSnapshotSchema.shape,
  ownerSkinHash: SkinHashFieldSchema,
});
export type CreativePlotView = z.infer<typeof CreativePlotViewSchema>;

export const PlayerCombatSummarySchema = z.strictObject({
  pvpKills: NonNegIntSchema,
  pvpDeaths: NonNegIntSchema,
  kdr: NonNegFloatSchema,
  mobKills: NonNegIntSchema,
  mobDeaths: NonNegIntSchema,
  envDeaths: NonNegIntSchema,
  highestMobLevelSlain: NonNegIntSchema,
  favoriteWeapons: z.array(WeaponStatSchema),
  recentCombat: z.array(CombatFeedRowSchema),
});
export type PlayerCombatSummary = z.infer<typeof PlayerCombatSummarySchema>;

export const PlayerGameplayCardSchema = z.strictObject({
  capturedAt: IsoTimestampSchema,
  crystals: NonNegIntSchema,
  rwfCredits: NonNegIntSchema,
  townName: z.string().nullable(),
  townKind: PlayerHomeKindSchema.nullable(),
  townRole: z.string().nullable(),
  townClaims: NonNegIntSchema,
  powerLevel: NonNegIntSchema,
  topSkill: z.string().nullable(),
  topSkillLevel: NonNegIntSchema,
  skills: z.record(z.string(), NonNegIntSchema),
  tracks: z.record(z.string(), NonNegIntSchema),
  questsCompleted: NonNegIntSchema,
  arenaBestWaves: z.record(z.string(), NonNegIntSchema),
  rwfMatches: NonNegIntSchema,
  rwfWins: NonNegIntSchema,
  rwfLosses: NonNegIntSchema,
  rwfKills: NonNegIntSchema,
  rwfDeaths: NonNegIntSchema,
});
export type PlayerGameplayCard = z.infer<typeof PlayerGameplayCardSchema>;

export const AdvancementFeedItemSchema = z.strictObject({
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  playerUuid: PlayerUuidSchema,
  playerName: z.string(),
  skinHash: SkinHashFieldSchema,
  advancementKey: z.string(),
  namespace: AdvancementNamespaceSchema,
  tab: AdvancementTabSchema,
  title: z.string(),
});
export type AdvancementFeedItem = z.infer<typeof AdvancementFeedItemSchema>;

export const ShardUpgradeFeedItemSchema = z.strictObject({
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  playerUuid: PlayerUuidSchema,
  playerName: z.string(),
  skinHash: SkinHashFieldSchema,
  itemMaterial: z.string(),
  fromTier: NonNegIntSchema,
  toTier: NonNegIntSchema,
  outcome: ShardOutcomeSchema,
  shardsSpent: NonNegIntSchema,
});
export type ShardUpgradeFeedItem = z.infer<typeof ShardUpgradeFeedItemSchema>;

export const PlayerProgressionCardSchema = z.strictObject({
  skillXp: z.record(z.string(), NonNegIntSchema),
  primaryTrack: z.string().nullable(),
  highestStormTier: NonNegIntSchema,
  discordLinked: z.boolean(),
  pvpOptIn: z.boolean(),
  questPoints: NonNegIntSchema,
  questCollections: NonNegIntSchema,
  questReputations: z.record(z.string(), z.number().int()),
  dailyBountiesCompleted: NonNegIntSchema,
  weeklyBountiesCompleted: NonNegIntSchema,
  spellCastsTotal: NonNegIntSchema,
  spellsUnlocked: NonNegIntSchema,
  spellFociCount: NonNegIntSchema,
  spellCastBreakdown: z.record(z.string(), NonNegIntSchema),
  advancementsStormCount: NonNegIntSchema,
  advancementsVanillaCount: NonNegIntSchema,
  advancementsByTab: z.record(z.string(), NonNegIntSchema),
  highestMobLevelSlain: NonNegIntSchema,
  recentAdvancements: z.array(AdvancementFeedItemSchema),
  recentShardUpgrades: z.array(ShardUpgradeFeedItemSchema),
});
export type PlayerProgressionCard = z.infer<typeof PlayerProgressionCardSchema>;

export const PlayerEconomyCardSchema = z.strictObject({
  chestShopsOwned: NonNegIntSchema,
  marketParcelsOwned: NonNegIntSchema,
  homesCount: NonNegIntSchema,
  gravesCreated: NonNegIntSchema,
  gravesRecovered: NonNegIntSchema,
  gravesExpired: NonNegIntSchema,
  depositBanksCount: NonNegIntSchema,
  stargateCount: NonNegIntSchema,
  merchantTrades: NonNegIntSchema,
  merchantRevenue: NonNegIntSchema,
  creativePlots: z.array(CreativePlotViewSchema),
});
export type PlayerEconomyCard = z.infer<typeof PlayerEconomyCardSchema>;

export const RwfMatchPlayerHistorySchema = z.strictObject({
  matchId: z.string(),
  mapId: z.string(),
  startedAt: IsoTimestampSchema,
  endedAt: IsoTimestampSchema,
  durationMs: NonNegIntSchema,
  winnerTeam: z.string().nullable(),
  team: z.string(),
  kit: z.string().nullable(),
  outcome: z.string(),
  kills: NonNegIntSchema,
  deaths: NonNegIntSchema,
  assists: NonNegIntSchema,
  damageDealt: NonNegFloatSchema,
  arms: NonNegIntSchema,
  defuses: NonNegIntSchema,
  creditsPaid: NonNegIntSchema,
});
export type RwfMatchPlayerHistory = z.infer<typeof RwfMatchPlayerHistorySchema>;

export const ArenaRunSummarySchema = z.strictObject({
  runId: z.string(),
  arenaId: z.string(),
  mode: ArenaRunModeSchema,
  startedAt: IsoTimestampSchema,
  endedAt: IsoTimestampSchema,
  wavesCleared: NonNegIntSchema,
  victory: z.boolean(),
  ominousTier: NonNegIntSchema,
  arenaClass: z.string().nullable(),
  kills: NonNegIntSchema,
  deaths: NonNegIntSchema,
  crystalsEarned: NonNegIntSchema,
  vaultsClaimed: NonNegIntSchema,
  survivalXp: NonNegIntSchema,
});
export type ArenaRunSummary = z.infer<typeof ArenaRunSummarySchema>;

export const PlayerMinigamesCardSchema = z.strictObject({
  rwfDetail: PlayerRwfDetailSchema.nullable(),
  recentRwfMatches: z.array(RwfMatchPlayerHistorySchema),
  arenaDetail: PlayerArenaDetailSchema.nullable(),
  recentArenaRuns: z.array(ArenaRunSummarySchema),
});
export type PlayerMinigamesCard = z.infer<typeof PlayerMinigamesCardSchema>;

export const PlayerCalendarDaySchema = z.strictObject({
  day: DayStringSchema,
  connectedHours: NonNegFloatSchema,
  activeHours: NonNegFloatSchema,
  sessions: NonNegIntSchema,
});
export type PlayerCalendarDay = z.infer<typeof PlayerCalendarDaySchema>;

export const PlayerProfileIdentitySchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: z.string(),
  skinHash: SkinHashFieldSchema,
  nickname: z.string().nullable(),
  online: z.boolean(),
  currentWorld: WorldBucketSchema.nullable(),
  currentMode: GameModeSchema.nullable(),
  afk: z.boolean(),
  firstSeenAt: IsoTimestampSchema,
  lastSeenAt: IsoTimestampSchema,
  activityIndex: z.number().min(0).max(5),
  activityGroup: ActivityGroupSchema,
  primaryGroup: z.string(),
  platform: PlatformSchema,
  clientVersion: z.string(),
  connectedMs: NonNegIntSchema,
  activeMs: NonNegIntSchema,
  afkMs: NonNegIntSchema,
  sessionsCount: NonNegIntSchema,
  longestSessionMs: NonNegIntSchema,
  meanSessionMs: NonNegIntSchema,
  pingMinMs: NullablePingSchema,
  pingAvgMs: NullablePingSchema,
  pingMaxMs: NullablePingSchema,
});
export type PlayerProfileIdentity = z.infer<typeof PlayerProfileIdentitySchema>;

export const PlayerProfileResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  player: PlayerProfileIdentitySchema,
  worldBreakdown: z.array(WorldShareSchema),
  modeBreakdown: z.array(ModeShareSchema),
  calendar365d: z.array(PlayerCalendarDaySchema),
  recentSessions: z.array(SessionSummarySchema),
  combat: PlayerCombatSummarySchema,
  gameplay: PlayerGameplayCardSchema.nullable(),
  progression: PlayerProgressionCardSchema.nullable(),
  vanilla: PlayerVanillaStatsSchema.nullable(),
  economy: PlayerEconomyCardSchema,
  minigames: PlayerMinigamesCardSchema,
});
export type PlayerProfileResponse = z.infer<typeof PlayerProfileResponseSchema>;
