import { z } from "zod";
import {
  BoundedNameSchema,
  INGEST_CONTRACT,
  IsoTimestampSchema,
  NonNegIntSchema,
  NonNegativeMsSchema,
  PlayerUuidSchema,
  UuidSchema,
  WorldBucketSchema,
} from "./contract.ts";
import {
  AdvancementNamespaceSchema,
  AdvancementTabSchema,
  RwfMatchPlayerSchema,
  ShardOutcomeSchema,
} from "./ingest-domain-schemas.ts";

export const RwfMatchCompletedEventSchema = z.strictObject({
  type: z.literal("rwf_match_completed"),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  matchId: z.string().min(1).max(128),
  mapId: z.string().min(1).max(80),
  startedAt: IsoTimestampSchema,
  endedAt: IsoTimestampSchema,
  durationMs: NonNegativeMsSchema,
  winnerTeam: z.string().min(1).max(32).nullable(),
  endReason: z.string().min(1).max(64),
  humansCount: NonNegIntSchema,
  botsCount: NonNegIntSchema,
  players: z.array(RwfMatchPlayerSchema).max(64),
});

export const ShardUpgradeEventSchema = z.strictObject({
  type: z.literal("shard_upgrade"),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  playerUuid: PlayerUuidSchema,
  playerName: BoundedNameSchema,
  itemMaterial: z.string().min(1).max(80),
  fromTier: NonNegIntSchema,
  toTier: NonNegIntSchema,
  outcome: ShardOutcomeSchema,
  shardsSpent: NonNegIntSchema,
  world: WorldBucketSchema,
});

export const AdvancementUnlockedEventSchema = z.strictObject({
  type: z.literal("advancement_unlocked"),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  playerUuid: PlayerUuidSchema,
  playerName: BoundedNameSchema,
  advancementKey: z.string().min(1).max(160),
  namespace: AdvancementNamespaceSchema,
  tab: AdvancementTabSchema,
  title: z.string().min(1).max(120),
});

export const FeatureActionEventSchema = z
  .strictObject({
    type: z.literal("feature_action"),
    eventId: UuidSchema,
    occurredAt: IsoTimestampSchema,
    playerUuid: PlayerUuidSchema,
    feature: z.string(),
    action: z.string(),
  })
  .refine(
    (event) =>
      INGEST_CONTRACT.featureActions.some(
        (key) => key.feature === event.feature && key.action === event.action,
      ),
    "Unknown product feature/action pair",
  );

export const FriendPairSchema = z
  .strictObject({
    playerLow: PlayerUuidSchema,
    playerHigh: PlayerUuidSchema,
    since: IsoTimestampSchema,
  })
  .refine((pair) => pair.playerLow < pair.playerHigh);

export const ShopTradeSchema = z
  .strictObject({
    tradeId: z.number().int().positive(),
    occurredAt: IsoTimestampSchema,
    customerUuid: PlayerUuidSchema,
    ownerUuid: PlayerUuidSchema.nullable(),
    source: z.enum(["chest", "admin", "catalog"]),
    direction: z.enum(["buy", "sell"]),
    material: z.string().regex(/^[\w:./-]{1,128}$/u),
    quantity: z.number().int().positive(),
    price: z.number().int().positive(),
    /**
     * Left out for a catalog trade, which has no shop, and while the capability
     * endpoint does not answer `tradeShops: true`.
     */
    shopId: z.number().int().positive().optional(),
  })
  .refine(
    (trade) => trade.source !== "catalog" || trade.shopId === undefined,
    "A catalog trade has no shop",
  );

// Null means the source module is unavailable. Only an authoritative empty
// snapshot can remove all friendships.
export const InsightsSnapshotEventSchema = z.strictObject({
  type: z.literal("insights_snapshot"),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  friendships: z
    .array(FriendPairSchema)
    .max(INGEST_CONTRACT.maxFriendPairs)
    .nullable(),
  trades: z
    .array(ShopTradeSchema)
    .max(INGEST_CONTRACT.maxShopTrades)
    .nullable(),
  moreTrades: z.boolean(),
});
