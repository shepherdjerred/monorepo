import { z } from "zod";
import {
  BoundedNameSchema,
  DayStringSchema,
  INGEST_CONTRACT,
  IsoTimestampSchema,
  NonNegIntSchema,
  PlayerUuidSchema,
  SkinHashFieldSchema,
  UuidSchema,
  WorldBucketSchema,
} from "./contract.ts";

/** How a player's world changed (`worldChangeCauses` in ingest-v1.json). */
export const WORLD_CHANGE_CAUSES = [
  "nether_portal",
  "end_portal",
  "end_gateway",
  "ender_pearl",
  "command",
  "plugin",
  "spectate",
  "dismount",
  "exit_bed",
  "consumable_effect",
  "respawn",
  "unknown",
] as const;
export type WorldChangeCause = (typeof WORLD_CHANGE_CAUSES)[number];
export const WorldChangeCauseSchema = z.enum(WORLD_CHANGE_CAUSES);

/** The server travel feature that moved the player (`travelRoutes`). */
export const TRAVEL_ROUTES = [
  "spawn",
  "home",
  "tpa",
  "back",
  "warp",
  "rtp",
  "travel_hub",
  "stargate",
] as const;
export type TravelRoute = (typeof TRAVEL_ROUTES)[number];
export const TravelRouteSchema = z.enum(TRAVEL_ROUTES);

/** Why the server flagged a world change as unexpected (`worldChangeAnomalies`). */
export const WORLD_CHANGE_ANOMALIES = [
  "nether_origin_mismatch",
  "nether_origin_missing",
  "unsanctioned_entry",
] as const;
export type WorldChangeAnomaly = (typeof WORLD_CHANGE_ANOMALIES)[number];
export const WorldChangeAnomalySchema = z.enum(WORLD_CHANGE_ANOMALIES);

/** What a refused player tried to do (`protectionActions`). */
export const PROTECTION_ACTIONS = [
  "build",
  "break",
  "interact",
  "open_container",
  "use_redstone",
  "damage_entity",
  "interact_entity",
  "place_entity",
  "attack_player",
  "teleport_into",
  "set_home",
  "lock",
  "pickup",
  "item_transfer",
] as const;
export type ProtectionAction = (typeof PROTECTION_ACTIONS)[number];
export const ProtectionActionSchema = z.enum(PROTECTION_ACTIONS);

/** Which rule refused it (`protectionReasons`). */
export const PROTECTION_REASONS = [
  "claim",
  "region",
  "pvp_off_here",
  "attacker_pvp_off",
  "victim_pvp_off",
  "others_pet",
  "locked",
  "private_pickup",
  "border",
  "other_owner",
  "no_placer",
  "other_placer",
  /** Recorded only by builds before towns counted its own pickup and transfer refusals. */
  "cancelled",
] as const;
export type ProtectionReason = (typeof PROTECTION_REASONS)[number];
export const ProtectionReasonSchema = z.enum(PROTECTION_REASONS);

/** The kind of land the refusal happened on (`protectionLands`). */
export const PROTECTION_LANDS = [
  "town",
  "camp",
  "region",
  "none",
  "unknown",
] as const;
export type ProtectionLand = (typeof PROTECTION_LANDS)[number];
export const ProtectionLandSchema = z.enum(PROTECTION_LANDS);

/**
 * One completed world change of a human player. `unexpected` is true exactly
 * when the server named an `anomaly`.
 */
export const WorldChangeEventSchema = z
  .strictObject({
    type: z.literal("world_change"),
    eventId: UuidSchema,
    occurredAt: IsoTimestampSchema,
    playerUuid: PlayerUuidSchema,
    playerName: BoundedNameSchema,
    fromWorld: WorldBucketSchema,
    toWorld: WorldBucketSchema,
    cause: WorldChangeCauseSchema,
    route: TravelRouteSchema.nullable(),
    // The overworld the player entered the shared Nether from, as the server
    // had it saved at the moment of the change.
    netherOrigin: WorldBucketSchema.nullable(),
    unexpected: z.boolean(),
    anomaly: WorldChangeAnomalySchema.nullable(),
  })
  .refine((event) => event.unexpected === (event.anomaly !== null), {
    message: "unexpected must be true exactly when anomaly is set",
    path: ["anomaly"],
  });
export type WorldChangeEvent = z.infer<typeof WorldChangeEventSchema>;

export const ProtectionDenialRowSchema = z.strictObject({
  action: ProtectionActionSchema,
  reason: ProtectionReasonSchema,
  land: ProtectionLandSchema,
  count: z.number().int().positive(),
});
export type ProtectionDenialRow = z.infer<typeof ProtectionDenialRowSchema>;

function denialKey(row: ProtectionDenialRow): string {
  return `${row.action}\u0000${row.reason}\u0000${row.land}`;
}

/**
 * Protection refusals the server counted over a window (about 5 minutes);
 * `occurredAt` is the window end. Rows are unique per (action, reason, land).
 */
export const ProtectionDenialsEventSchema = z.strictObject({
  type: z.literal("protection_denials"),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  windowStart: IsoTimestampSchema,
  denials: z
    .array(ProtectionDenialRowSchema)
    .min(1)
    .max(INGEST_CONTRACT.maxProtectionDenialRows)
    .refine(
      (rows) => new Set(rows.map((row) => denialKey(row))).size === rows.length,
      {
        message:
          "Protection denial rows must be unique per action, reason, and land",
      },
    ),
});
export type ProtectionDenialsEvent = z.infer<
  typeof ProtectionDenialsEventSchema
>;

/** Read-API window, same values as `/api/v1/server-health`. */
export const TRAVEL_WINDOWS = ["24h", "7d", "30d"] as const;
export type TravelWindow = (typeof TRAVEL_WINDOWS)[number];
export const TravelWindowSchema = z.enum(TRAVEL_WINDOWS);
export const DEFAULT_TRAVEL_WINDOW: TravelWindow = "7d";

export const WorldChangeRouteCountSchema = z.strictObject({
  fromWorld: WorldBucketSchema,
  toWorld: WorldBucketSchema,
  cause: WorldChangeCauseSchema,
  route: TravelRouteSchema.nullable(),
  changes: NonNegIntSchema,
  unexpected: NonNegIntSchema,
});
export type WorldChangeRouteCount = z.infer<typeof WorldChangeRouteCountSchema>;

export const WorldChangeAnomalyCountSchema = z.strictObject({
  anomaly: WorldChangeAnomalySchema,
  count: NonNegIntSchema,
});

export const WorldChangeDayPointSchema = z.strictObject({
  day: DayStringSchema,
  changes: NonNegIntSchema,
  unexpected: NonNegIntSchema,
});

/** `GET /api/v1/world-changes`: aggregates only, never player identities. */
export const WorldChangesResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  window: TravelWindowSchema,
  totalChanges: NonNegIntSchema,
  unexpectedChanges: NonNegIntSchema,
  uniquePlayers: NonNegIntSchema,
  routes: z.array(WorldChangeRouteCountSchema),
  anomalies: z.array(WorldChangeAnomalyCountSchema),
  daily: z.array(WorldChangeDayPointSchema),
});
export type WorldChangesResponse = z.infer<typeof WorldChangesResponseSchema>;

export const UnexpectedWorldChangeSchema = z.strictObject({
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  playerUuid: PlayerUuidSchema,
  playerName: z.string(),
  skinHash: SkinHashFieldSchema,
  fromWorld: WorldBucketSchema,
  toWorld: WorldBucketSchema,
  cause: WorldChangeCauseSchema,
  route: TravelRouteSchema.nullable(),
  netherOrigin: WorldBucketSchema.nullable(),
  anomaly: WorldChangeAnomalySchema,
});
export type UnexpectedWorldChange = z.infer<typeof UnexpectedWorldChangeSchema>;

/** `GET /api/staff/world-changes/unexpected`: newest first, bounded. */
export const StaffUnexpectedWorldChangesResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  window: TravelWindowSchema,
  total: NonNegIntSchema,
  items: z.array(UnexpectedWorldChangeSchema),
});
export type StaffUnexpectedWorldChangesResponse = z.infer<
  typeof StaffUnexpectedWorldChangesResponseSchema
>;

export const ProtectionDenialBreakdownSchema = z.strictObject({
  action: ProtectionActionSchema,
  reason: ProtectionReasonSchema,
  land: ProtectionLandSchema,
  count: NonNegIntSchema,
});

export const ProtectionDenialDayPointSchema = z.strictObject({
  day: DayStringSchema,
  denials: NonNegIntSchema,
});

/** `GET /api/v1/protection-denials`: aggregate refusal counts. */
export const ProtectionDenialsResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  window: TravelWindowSchema,
  totalDenials: NonNegIntSchema,
  byAction: z.array(
    z.strictObject({ action: ProtectionActionSchema, count: NonNegIntSchema }),
  ),
  byReason: z.array(
    z.strictObject({ reason: ProtectionReasonSchema, count: NonNegIntSchema }),
  ),
  byLand: z.array(
    z.strictObject({ land: ProtectionLandSchema, count: NonNegIntSchema }),
  ),
  breakdown: z.array(ProtectionDenialBreakdownSchema),
  daily: z.array(ProtectionDenialDayPointSchema),
});
export type ProtectionDenialsResponse = z.infer<
  typeof ProtectionDenialsResponseSchema
>;
