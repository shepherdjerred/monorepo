/**
 * The redesigned Economy page's three reads. All crystals, and only totals and
 * balances that are already public: no single trade or payment of a player.
 */
import { z } from "zod";
import { PlayerUuidSchema } from "@shepherdjerred/storm-stats/shared/contract.ts";

export const ECONOMY_FLOWS_API_PATH = "/api/v1/economy/flows";
export const ECONOMY_WEALTH_API_PATH = "/api/v1/economy/wealth";
export const ECONOMY_MARKET_API_PATH = "/api/v1/economy/market";

/** A line through fewer days than this says little about a price. */
export const PRICE_LINE_MIN_DAYS = 5;

/** What crystals are earned from or spent on, from the server's side. */
export const EconomyCategorySchema = z.enum([
  "gifts",
  "skills",
  "staff",
  "quests",
  "events",
  "shops",
  "arena",
  "snd",
  "tracks",
  "teleports",
  "plot-rent",
  "town-fees",
  "locks",
  "rebalance",
  "misc",
]);
export type EconomyCategory = z.infer<typeof EconomyCategorySchema>;

const CountSchema = z.number().int().nonnegative();
const DaySchema = z.iso.date();

export const EconomyFlowsResponseSchema = z.strictObject({
  /** The first day on record through yesterday, or null before any record. */
  days: z.strictObject({ first: DaySchema, last: DaySchema }).nullable(),
  /** A day and category without a row had nothing earned or spent. */
  flows: z.array(
    z.strictObject({
      day: DaySchema,
      category: EconomyCategorySchema,
      earned: CountSchema,
      spent: CountSchema,
    }),
  ),
});
export type EconomyFlowsResponse = z.infer<typeof EconomyFlowsResponseSchema>;

const RichPlayerSchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: z.string(),
  skinHash: z.string().nullable(),
  crystals: CountSchema,
  townName: z.string().nullable(),
});

export const EconomyWealthResponseSchema = z.strictObject({
  /** Crystals all players hold together. */
  held: CountSchema,
  /**
   * `held` split by rank, then what belongs to players who haven't played
   * since records began, whom no list shows. The five parts add up to it.
   */
  shares: z.strictObject({
    richest: CountSchema,
    secondToTenth: CountSchema,
    eleventhToThirtieth: CountSchema,
    everyoneElse: CountSchema,
    away: CountSchema,
  }),
  players: z.array(RichPlayerSchema),
  towns: z.array(z.strictObject({ name: z.string(), crystals: CountSchema })),
  /** Where the 30 richest live. */
  homes: z.strictObject({
    town: CountSchema,
    camp: CountSchema,
    none: CountSchema,
  }),
});
export type EconomyWealthResponse = z.infer<typeof EconomyWealthResponseSchema>;

export const ShopKindSchema = z.enum(["catalog", "admin", "chest"]);
export type ShopKind = z.infer<typeof ShopKindSchema>;

export const EconomyMarketResponseSchema = z.strictObject({
  windowDays: CountSchema,
  /** Player and town chest shops open now; null before the server says. */
  chestShops: CountSchema.nullable(),
  trades: CountSchema,
  kinds: z.array(
    z.strictObject({
      kind: ShopKindSchema,
      trades: CountSchema,
      crystals: CountSchema,
    }),
  ),
  items: z.array(
    z.strictObject({
      material: z.string(),
      trades: CountSchema,
      bought: CountSchema,
      sold: CountSchema,
      quantity: CountSchema,
      crystals: CountSchema,
    }),
  ),
  /** The most traded items that have enough days for a price line. */
  prices: z.array(
    z.strictObject({
      material: z.string(),
      kind: ShopKindSchema,
      /** What the player did: bought from the shop, or sold to it. */
      direction: z.enum(["buy", "sell"]),
      /** Average price of one item on each day it traded, oldest first. */
      days: z.array(
        z.strictObject({ day: DaySchema, price: z.number().positive() }),
      ),
    }),
  ),
});
export type EconomyMarketResponse = z.infer<typeof EconomyMarketResponseSchema>;
