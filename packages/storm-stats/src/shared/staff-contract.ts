import { z } from "zod";
import {
  StaffEvidenceEventSchema,
  StaffModerationEventSchema,
} from "./ingest-events.ts";
import {
  BounceCategorySchema,
  EndReasonSchema,
  IsoTimestampSchema,
  NonNegFloatSchema,
  NonNegIntSchema,
  NullablePingSchema,
  PercentSchema,
  PlatformSchema,
  PlayerDirectoryRowSchema,
  PlayerUuidSchema,
  SkinHashFieldSchema,
  UuidSchema,
} from "./contract.ts";

export const StaffRecordSchema = z.discriminatedUnion("type", [
  StaffEvidenceEventSchema,
  StaffModerationEventSchema,
]);
export const StaffModerationResponseSchema = z.strictObject({
  player: z
    .strictObject({ uuid: PlayerUuidSchema, name: z.string() })
    .nullable(),
  records: z.array(
    z.strictObject({
      event: StaffRecordSchema,
      playerName: z.string().nullable(),
      chunkCount: NonNegIntSchema.nullable(),
    }),
  ),
  brands: z.array(
    z.strictObject({
      brand: z.string(),
      version: z.string(),
      platform: z.string(),
    }),
  ),
  lifetimeMining: z
    .strictObject({ blocksMined: NonNegIntSchema, oresMined: NonNegIntSchema })
    .nullable(),
  mining: z
    .strictObject({
      diamondOre: NonNegIntSchema,
      otherBlocks: NonNegIntSchema,
      activeMs: NonNegIntSchema,
      placedOreExcluded: NonNegIntSchema,
      samples: NonNegIntSchema,
    })
    .nullable(),
  standing: z
    .strictObject({
      banned: z.boolean().nullable(),
      muted: z.boolean().nullable(),
      capturedAt: IsoTimestampSchema.nullable(),
    })
    .nullable(),
});
export type StaffModerationResponse = z.infer<
  typeof StaffModerationResponseSchema
>;

export const StaffNetworkResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  countries: z.array(
    z.strictObject({
      countryCode: z.string(),
      countryName: z.string(),
      players: NonNegIntSchema,
      sharePercent: PercentSchema,
      pingAvgMs: NullablePingSchema,
    }),
  ),
  joinAddresses: z.array(
    z.strictObject({
      joinAddress: z.string(),
      players: NonNegIntSchema,
      sessions: NonNegIntSchema,
      lastSeenAt: IsoTimestampSchema,
    }),
  ),
  clientVersions: z.array(
    z.strictObject({
      platform: PlatformSchema,
      clientVersion: z.string(),
      players: NonNegIntSchema,
      sessions: NonNegIntSchema,
      sharePercent: PercentSchema,
      pingAvgMs: NullablePingSchema,
    }),
  ),
  sessionEndReasons: z.array(
    z.strictObject({
      endReason: EndReasonSchema,
      sessions: NonNegIntSchema,
      sharePercent: PercentSchema,
    }),
  ),
});
export type StaffNetworkResponse = z.infer<typeof StaffNetworkResponseSchema>;

export const StaffBouncesResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  byCategory: z.array(
    z.strictObject({
      category: BounceCategorySchema,
      count: NonNegIntSchema,
      uniquePlayers: NonNegIntSchema,
    }),
  ),
  recentBounces: z.array(
    z.strictObject({
      eventId: UuidSchema,
      occurredAt: IsoTimestampSchema,
      playerUuid: PlayerUuidSchema.nullable(),
      playerName: z.string(),
      skinHash: SkinHashFieldSchema,
      category: BounceCategorySchema,
      reason: z.string(),
      joinAddress: z.string().nullable(),
    }),
  ),
});
export type StaffBouncesResponse = z.infer<typeof StaffBouncesResponseSchema>;

export const StaffQuerySummarySchema = z.strictObject({
  matchedPlayers: NonNegIntSchema,
  totalConnectedHours: NonNegFloatSchema,
  totalActiveHours: NonNegFloatSchema,
  meanActiveHours: NonNegFloatSchema,
  totalSessions: NonNegIntSchema,
  regularCount: NonNegIntSchema,
  activeCount: NonNegIntSchema,
  irregularCount: NonNegIntSchema,
  inactiveCount: NonNegIntSchema,
});
export type StaffQuerySummary = z.infer<typeof StaffQuerySummarySchema>;

export const StaffQueryResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  summary: StaffQuerySummarySchema,
  players: z.array(PlayerDirectoryRowSchema),
});
export type StaffQueryResponse = z.infer<typeof StaffQueryResponseSchema>;

export const StaffPlayerOverlayResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  uuid: PlayerUuidSchema,
  name: z.string(),
  joinAddresses: z.array(
    z.strictObject({
      joinAddress: z.string(),
      sessions: NonNegIntSchema,
      lastUsedAt: IsoTimestampSchema,
    }),
  ),
  geolocations: z.array(
    z.strictObject({
      countryCode: z.string(),
      countryName: z.string(),
      sessions: NonNegIntSchema,
      lastSeenAt: IsoTimestampSchema,
    }),
  ),
  clientBrands: z.array(
    z.strictObject({
      brand: z.string(),
      clientVersion: z.string(),
      platform: PlatformSchema,
      lastSeenAt: IsoTimestampSchema,
    }),
  ),
  bounces: z.array(
    z.strictObject({
      eventId: UuidSchema,
      occurredAt: IsoTimestampSchema,
      category: BounceCategorySchema,
      reason: z.string(),
      joinAddress: z.string().nullable(),
    }),
  ),
});
export type StaffPlayerOverlayResponse = z.infer<
  typeof StaffPlayerOverlayResponseSchema
>;
