import { useMemo } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { economySections } from "@shepherdjerred/storm-stats/next/economy/sections.ts";
import {
  sectionGroup,
  type SideGroup,
} from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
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
import { ItemIcon } from "./item-icon.tsx";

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

/** The side list's pictures, in its order. */
const SIDE_PICTURES = [
  "amethyst_shard",
  "comparator",
  "gold_ingot",
  "emerald",
  "name_tag",
];

/** Item prices is one of the Economy pages, so its list leads to the others. */
export function economyGroups(
  itemsHref: string,
  /** On a page below the list, such as one item's. */
  underItems = false,
): SideGroup[] {
  const economy = sectionGroup(
    "/economy",
    economySections,
    "Crystals in and out",
  );
  const links = [
    ...economy.links,
    { href: itemsHref, label: "Item prices", current: underItems },
  ].map((link, index) => {
    const id = SIDE_PICTURES[index];
    return id === undefined
      ? link
      : { ...link, icon: <ItemIcon id={id} size={16} /> };
  });
  return [{ links }];
}
