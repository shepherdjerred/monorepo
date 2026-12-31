import { useMemo } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import {
  ITEMS_TRADES_API,
  ItemTradesResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/items.ts";
import {
  ALL_ITEMS,
  itemRows,
} from "@shepherdjerred/storm-stats/shared/next/items-list.ts";
import type { Price } from "@shepherdjerred/storm-stats/shared/next/items-pricing.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";

export const BOUND_WORDS: Readonly<Record<Price["bound"], string>> = {
  about: "About",
  floor: "At least",
  ceiling: "Up to",
};

export const BASIS_WORDS: Readonly<Record<Price["basis"], string>> = {
  trades: "Traded",
  shops: "NPC shops",
  similar: "Similar item",
  recipe: "Recipe",
};

/** Every item with its price, which takes the trades from the server. */
export function useItemRows() {
  const query = useApiQuery(ITEMS_TRADES_API, ItemTradesResponseSchema);
  const trades = Loaded.getOrElse(query.state, undefined);
  const rows = useMemo(
    () => (trades === undefined ? undefined : itemRows(ALL_ITEMS, trades)),
    [trades],
  );
  return { query, rows };
}
