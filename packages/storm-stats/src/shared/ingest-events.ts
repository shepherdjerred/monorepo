import { ConnectionDiagnosticEventSchema } from "./connection-diagnostics.ts";
import { z } from "zod";
import {
  BounceCategorySchema,
  BoundedNameSchema,
  CombatKindSchema,
  EndReasonSchema,
  GameModeSchema,
  INGEST_CONTRACT,
  IsoCountryCodeSchema,
  IsoTimestampSchema,
  MobLevelSchema,
  NonNegIntSchema,
  NonNegativeMsSchema,
  NullablePingSchema,
  OnlinePlayerSummarySchema,
  PlatformSchema,
  PlayerHomeKindSchema,
  PlayerUuidSchema,
  SkinTextureHashSchema,
  UuidSchema,
  WorldBucketSchema,
} from "./contract.ts";
import {
  DomainSnapshotsSchema,
  EconomySummarySnapshotSchema,
  PlayerArenaDetailSnapshotSchema,
  PlayerJourneySchema,
  PlayerProgressionSnapshotSchema,
  PlayerResourcesSchema,
  PlayerRwfDetailSnapshotSchema,
  PlayerVanillaStatsSchema,
  PlayerWorldExtrasSchema,
  ServerHealthSnapshotSchema,
  TownSummarySnapshotSchema,
} from "./ingest-domain-schemas.ts";
import {
  AdvancementUnlockedEventSchema,
  RwfMatchCompletedEventSchema,
  ShardUpgradeEventSchema,
  FeatureActionEventSchema,
  InsightsSnapshotEventSchema,
} from "./ingest-gameplay.ts";
import { ArenaRunCompletedEventSchema } from "./ingest/arena-runs.ts";
import { DuelEventSchema } from "./ingest/duels.ts";
import { DETAIL_EVENT_SCHEMAS } from "./ingest-details.ts";
import { GameCountersEventSchema } from "./ingest-game-counters.ts";
import {
  ProtectionDenialsEventSchema,
  WorldChangeEventSchema,
} from "./travel-contract.ts";

export const SessionStartedEventSchema = z.strictObject({
  type: z.literal("session_started"),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  sessionId: UuidSchema,
  playerUuid: PlayerUuidSchema,
  playerName: BoundedNameSchema,
  firstSeenAt: IsoTimestampSchema,
  platform: PlatformSchema,
  clientVersion: z.string().min(1).max(64),
  clientBrand: z.string().min(1).max(64).nullable(),
  joinAddress: z.string().min(1).max(255).nullable(),
  countryCode: IsoCountryCodeSchema.nullable(),
  countryName: z.string().min(1).max(80).nullable(),
});

export const SessionIntervalEventSchema = z.strictObject({
  type: z.literal("session_interval"),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  intervalEnd: IsoTimestampSchema,
  sessionId: UuidSchema,
  playerUuid: PlayerUuidSchema,
  playerName: BoundedNameSchema,
  world: WorldBucketSchema,
  mode: GameModeSchema,
  connectedMs: NonNegativeMsSchema,
  activeMs: NonNegativeMsSchema,
  pingMs: NullablePingSchema,
});

export const SessionEndedEventSchema = z.strictObject({
  type: z.literal("session_ended"),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  sessionId: UuidSchema,
  playerUuid: PlayerUuidSchema,
  playerName: BoundedNameSchema,
  startedAt: IsoTimestampSchema,
  connectedMs: NonNegativeMsSchema,
  activeMs: NonNegativeMsSchema,
  endReason: EndReasonSchema,
  pingMinMs: NullablePingSchema,
  pingAvgMs: NullablePingSchema,
  pingMaxMs: NullablePingSchema,
});

export const CombatEventSchema = z.strictObject({
  type: z.literal("combat_event"),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  sessionId: UuidSchema.nullable(),
  combatKind: CombatKindSchema,
  killerUuid: PlayerUuidSchema.nullable(),
  killerName: BoundedNameSchema.nullable(),
  victimUuid: PlayerUuidSchema.nullable(),
  victimName: BoundedNameSchema.nullable(),
  mobType: z.string().min(1).max(64).nullable(),
  weapon: z.string().min(1).max(80),
  world: WorldBucketSchema,
  mobLevel: MobLevelSchema.nullable(),
});

/** Where a kicked player was and what preceded the kick (additive in v3). */
export const ConnectionBounceContextSchema = z.strictObject({
  platform: PlatformSchema,
  clientVersion: z.string().min(1).max(64).nullable(),
  clientBrand: z.string().min(1).max(64).nullable(),
  pingMs: NullablePingSchema,
  world: z.string().min(1).max(64),
  x: z.number(),
  y: z.number(),
  z: z.number(),
  lastTeleport: z.string().min(1).max(160).nullable(),
  evidence: z.string().min(1).max(480).nullable(),
});

export const ConnectionBounceEventSchema = z.strictObject({
  type: z.literal("connection_bounce"),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  playerUuid: PlayerUuidSchema.nullable(),
  playerName: BoundedNameSchema,
  category: BounceCategorySchema,
  reason: z.string().max(240),
  joinAddress: z.string().min(1).max(255).nullable(),
  // Optional so storm-stats can deploy before plugins that send them.
  kickCause: z.string().min(1).max(64).nullable().optional(),
  context: ConnectionBounceContextSchema.nullable().optional(),
});

export const StaffEvidenceEventSchema = z.strictObject({
  type: z.literal("staff_evidence"),
  sourceSequence: z.number().int().positive(),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  playerUuid: PlayerUuidSchema,
  playerName: BoundedNameSchema,
  source: z.enum(["safety", "grim"]),
  surface: z.string(),
  audience: z.string(),
  text: z.string(),
  outcome: z.string(),
  details: z.string(),
  objectRef: z.string(),
});

export const StaffModerationEventSchema = z.strictObject({
  type: z.literal("staff_moderation"),
  sourceSequence: z.number().int().positive(),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  playerUuid: PlayerUuidSchema,
  action: z.string(),
  actorName: z.string(),
  actorUuid: PlayerUuidSchema.nullable(),
  source: z.enum(["essentials", "chat"]),
  reason: z.string(),
  expiresAt: IsoTimestampSchema.nullable(),
});

export const StaffModerationResetEventSchema = z.strictObject({
  type: z.literal("staff_moderation_reset"),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  playerUuid: PlayerUuidSchema,
  source: z.enum(["essentials", "chat"]),
  sourceSequence: NonNegIntSchema,
});

export const StaffSafetyResetEventSchema = z.strictObject({
  type: z.literal("staff_safety_reset"),
  sourceSequence: NonNegIntSchema,
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  playerUuid: PlayerUuidSchema,
});

export const StaffMiningEventSchema = z.strictObject({
  type: z.literal("staff_mining"),
  sourceSequence: z.number().int().positive(),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  playerUuid: PlayerUuidSchema,
  playerName: BoundedNameSchema,
  world: z.string().min(1).max(128),
  windowStart: IsoTimestampSchema,
  diamondOre: NonNegIntSchema,
  otherBlocks: NonNegIntSchema,
  activeMs: NonNegativeMsSchema,
  placedOreExcluded: NonNegIntSchema,
});

export const StaffMiningResetEventSchema = z.strictObject({
  type: z.literal("staff_mining_reset"),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  playerUuid: PlayerUuidSchema,
  sourceSequence: NonNegIntSchema,
});

export const StaffStandingEventSchema = z.strictObject({
  type: z.literal("staff_standing"),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  playerUuid: PlayerUuidSchema,
  sourceSequence: z.number().int().positive(),
  banned: z.boolean().nullable(),
  banExpiresAt: IsoTimestampSchema.nullable(),
  muted: z.boolean().nullable(),
  muteExpiresAt: IsoTimestampSchema.nullable(),
});

export const StaffStandingResetEventSchema = z.strictObject({
  type: z.literal("staff_standing_reset"),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  playerUuid: PlayerUuidSchema,
  sourceSequence: NonNegIntSchema,
});

export const StaffEvidenceChunkEventSchema = z.strictObject({
  type: z.literal("staff_evidence_chunk"),
  sourceSequence: z.number().int().positive(),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  evidenceId: UuidSchema,
  playerUuid: PlayerUuidSchema,
  chunkIndex: z.number().int().min(0),
  chunkCount: z.number().int().min(1),
  data: z
    .string()
    .min(1)
    .max(16_384)
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u),
});

export const StaffModerationChunkEventSchema = z.strictObject({
  type: z.literal("staff_moderation_chunk"),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  sourceSequence: z.number().int().positive(),
  recordId: UuidSchema,
  playerUuid: PlayerUuidSchema,
  source: z.enum(["essentials", "chat"]),
  actorUuid: PlayerUuidSchema.nullable(),
  actorName: z.string(),
  action: z.string(),
  expiresAt: IsoTimestampSchema.nullable(),
  chunkIndex: z.number().int().min(0),
  chunkCount: z.number().int().min(1),
  data: z
    .string()
    .min(1)
    .max(16_384)
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u),
});

export const IngestEventSchema = z.discriminatedUnion("type", [
  ConnectionDiagnosticEventSchema,
  SessionStartedEventSchema,
  SessionIntervalEventSchema,
  SessionEndedEventSchema,
  CombatEventSchema,
  ConnectionBounceEventSchema,
  RwfMatchCompletedEventSchema,
  ArenaRunCompletedEventSchema,
  DuelEventSchema,
  ShardUpgradeEventSchema,
  AdvancementUnlockedEventSchema,
  StaffEvidenceEventSchema,
  StaffModerationEventSchema,
  StaffModerationResetEventSchema,
  StaffSafetyResetEventSchema,
  StaffMiningEventSchema,
  StaffMiningResetEventSchema,
  StaffStandingEventSchema,
  StaffStandingResetEventSchema,
  StaffEvidenceChunkEventSchema,
  StaffModerationChunkEventSchema,
  WorldChangeEventSchema,
  ProtectionDenialsEventSchema,
  FeatureActionEventSchema,
  InsightsSnapshotEventSchema,
  GameCountersEventSchema,
  ...DETAIL_EVENT_SCHEMAS,
]);
export type IngestEvent = z.infer<typeof IngestEventSchema>;

export const PlayerGameplaySnapshotSchema = z.strictObject({
  playerUuid: PlayerUuidSchema,
  playerName: BoundedNameSchema,
  capturedAt: IsoTimestampSchema,
  nickname: z.string().min(1).max(64).nullable(),
  primaryGroup: z.string().min(1).max(64),
  crystals: NonNegIntSchema,
  rwfCredits: NonNegIntSchema,
  townName: z.string().min(1).max(80).nullable(),
  townKind: PlayerHomeKindSchema.nullable(),
  townRole: z.string().min(1).max(40).nullable(),
  townClaims: NonNegIntSchema,
  powerLevel: NonNegIntSchema,
  topSkill: z.string().min(1).max(40).nullable(),
  topSkillLevel: NonNegIntSchema,
  skills: z.record(z.string().min(1).max(40), NonNegIntSchema),
  tracks: z.record(z.string().min(1).max(40), NonNegIntSchema).nullable(),
  questsCompleted: NonNegIntSchema.nullable(),
  arenaBestWaves: z.record(z.string().min(1).max(64), NonNegIntSchema),
  rwfMatches: NonNegIntSchema,
  rwfWins: NonNegIntSchema,
  rwfLosses: NonNegIntSchema,
  rwfKills: NonNegIntSchema,
  rwfDeaths: NonNegIntSchema,
  progression: PlayerProgressionSnapshotSchema.nullable(),
  rwfDetail: PlayerRwfDetailSnapshotSchema.nullable(),
  arenaDetail: PlayerArenaDetailSnapshotSchema.nullable(),
  vanillaStats: PlayerVanillaStatsSchema.nullable(),
  worldExtras: PlayerWorldExtrasSchema.nullable(),
  // Rolling-deploy compatibility: plugin builds older than the new-player
  // journey (resources, journey) or the server's first-join time
  // (firstPlayedAt) omit those keys, and the game server can roll out hours
  // after storm-stats. Absent means "not reported by this plugin build" and is
  // treated exactly like null. Current plugin builds always send every key.
  resources: PlayerResourcesSchema.nullable().optional(),
  journey: PlayerJourneySchema.nullable().optional(),
  // When the game server first saw this player. Backfilled snapshots cover
  // players who never had a recorded session, so this, not capturedAt, is
  // their first-seen time.
  firstPlayedAt: IsoTimestampSchema.nullable().optional(),
  // Same rolling-deploy rule: absent = not reported by this plugin build.
  // null = no custom skin known (the site shows its generated avatar). Only a
  // non-null hash is stored; absent or null never clears a known hash.
  skinTextureHash: SkinTextureHashSchema.nullable().optional(),
});
export type PlayerGameplaySnapshot = z.infer<
  typeof PlayerGameplaySnapshotSchema
>;

// A null section is unknown: what is stored stays.
export const ServerSnapshotSchema = z.strictObject({
  capturedAt: IsoTimestampSchema,
  onlinePlayers: z.array(OnlinePlayerSummarySchema).max(256).nullable(),
  maxPlayers: z.number().int().min(1).max(1000),
  townsCount: NonNegIntSchema,
  towns: z.array(TownSummarySnapshotSchema).max(200).nullable(),
  health: ServerHealthSnapshotSchema.nullable(),
  economy: EconomySummarySnapshotSchema.nullable(),
});
export type ServerSnapshot = z.infer<typeof ServerSnapshotSchema>;

export const IngestBatchSchema = z.strictObject({
  schemaVersion: z.literal(3),
  batchId: UuidSchema,
  serverName: z.string().min(1).max(80),
  sentAt: IsoTimestampSchema,
  events: z.array(IngestEventSchema).max(INGEST_CONTRACT.maxEventsPerBatch),
  playerSnapshots: z
    .array(PlayerGameplaySnapshotSchema)
    .max(INGEST_CONTRACT.maxPlayerSnapshotsPerBatch),
  serverSnapshot: ServerSnapshotSchema.nullable(),
  domainSnapshots: DomainSnapshotsSchema.nullable(),
});
export type IngestBatch = z.infer<typeof IngestBatchSchema>;
