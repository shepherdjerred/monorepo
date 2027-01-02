import { z } from "zod";

export const ITEMS_TRADES_API = "/api/v1/items/trades";

/** How many full days of trades are priced, ending yesterday. */
export const TRADE_DAYS = 30;

/** Trades between players in one item. */
export const ItemTradesSchema = z.object({
  item: z.string(),
  trades: z.number().int().positive(),
  quantity: z.number().int().positive(),
  crystals: z.number().int().positive(),
});

export const ItemTradesResponseSchema = z.object({
  items: z.array(ItemTradesSchema),
});
export type ItemTradesResponse = z.infer<typeof ItemTradesResponseSchema>;
