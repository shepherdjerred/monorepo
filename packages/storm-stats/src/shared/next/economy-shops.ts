/**
 * Player and town chest shops: what they offer now and which trade most. Only
 * totals per shop; nothing says who bought or sold there.
 */
import { z } from "zod";
import {
  PlayerUuidSchema,
  SkinHashFieldSchema,
} from "@shepherdjerred/storm-stats/shared/contract.ts";

export const ECONOMY_SHOPS_API_PATH = "/api/v1/economy/shops";

const CountSchema = z.number().int().nonnegative();

/** A shop whose owner can't be listed is never sent. */
const ShopSchema = z.strictObject({
  shopId: z.number().int().positive(),
  owner: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("player"),
      uuid: PlayerUuidSchema,
      name: z.string(),
      skinHash: SkinHashFieldSchema,
    }),
    z.strictObject({ kind: z.literal("town"), name: z.string() }),
  ]),
  /** The item, without `minecraft:`. */
  material: z.string(),
  /** Whether it is more than a plain item, such as an enchanted one. */
  special: z.boolean(),
});
export type Shop = z.infer<typeof ShopSchema>;

export const EconomyShopsResponseSchema = z.strictObject({
  windowDays: CountSchema,
  /** The ten with the most trades in the window. */
  busiest: z.array(
    ShopSchema.extend({ trades: CountSchema, crystals: CountSchema }),
  ),
  /** Every listed shop, by item and then the cheapest to buy from. */
  listings: z.array(
    ShopSchema.extend({
      /** How many items the prices are for. */
      quantity: z.number().int().positive(),
      /** Crystals to buy them; null when the shop doesn't sell. */
      buyPrice: CountSchema.nullable(),
      /** Crystals the shop pays for them; null when it doesn't buy. */
      sellPrice: CountSchema.nullable(),
      stock: CountSchema.nullable(),
    }),
  ),
});
export type EconomyShopsResponse = z.infer<typeof EconomyShopsResponseSchema>;
