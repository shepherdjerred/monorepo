import { itemSheet } from "@shepherdjerred/storm-theme/art";
import { itemSources } from "./items-catalog.ts";
import {
  priceItems,
  questPay,
  shopPrices,
  type Price,
  type Trades,
} from "./items-pricing.ts";
import type { ItemTradesResponse } from "./items.ts";

// The item list: every item with its price and kind, and how the page narrows
// and orders them.

export const ITEM_KINDS = [
  "Building blocks",
  "Colour blocks",
  "Food and farming",
  "Ores and metals",
  "Plants",
  "Rare and collectible",
  "Redstone and rails",
  "Tools and armour",
  "Wood",
  "Everything else",
] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/** Parts of ids, tried in order: the first kind to match an id wins. */
const KIND_WORDS: readonly (readonly [ItemKind, readonly string[]])[] = [
  [
    "Rare and collectible",
    [
      "smithing_template|music_disc|disc_|pottery_sherd|banner|_head$|skull",
      "goat_horn|totem|nautilus|heart_of|echo|recovery|elytra|nether_star",
      "dragon|beacon|conduit|sniffer",
    ],
  ],
  [
    "Tools and armour",
    [
      "sword|axe|pickaxe|shovel|_hoe|helmet|chestplate|leggings|boots|shield",
      "bow$|crossbow|arrow|trident|mace|spear|fishing_rod|shears|flint_and",
      "brush|spyglass|horse_armor|wolf_armor|saddle|bucket|compass|clock",
      "^lead$|name_tag|bundle|harness",
    ],
  ],
  [
    "Food and farming",
    [
      "bread|cooked|apple|carrot|potato|beef|pork|mutton|chicken|^cod$|salmon",
      "tropical_fish|puffer|stew|soup|pie|cookie|cake|melon_slice|berries",
      "honey_bottle|beetroot$|rabbit|dried_kelp$|milk|egg|wheat$|sugar$|cocoa",
    ],
  ],
  [
    "Ores and metals",
    [
      "ingot|_ore$|raw_|nugget|diamond|emerald|coal|quartz$|lapis|amethyst",
      "debris|scrap|iron_block|gold_block|copper_block|netherite",
    ],
  ],
  [
    "Redstone and rails",
    [
      "redstone|piston|repeater|comparator|observer|hopper|dispenser|dropper",
      "lever|rail|minecart|button|pressure_plate|sculk|tripwire|daylight",
      "target|crafter|tnt",
    ],
  ],
  [
    "Plants",
    [
      "sapling|flower|tulip|dandelion|poppy|orchid|allium|bluet|daisy|lily",
      "rose|fern|grass|leaves|vine|moss|mushroom|coral|seeds|bush|azalea",
      "petals|lichen|kelp|cactus|bamboo$|lilac|peony|cornflower|propagule",
    ],
  ],
  [
    "Wood",
    [
      "oak|spruce|birch|jungle|acacia|mangrove|cherry|poplar|crimson|warped",
      "bamboo|stick$|^chest$|trapped_chest|barrel|bookshelf|ladder|crafting",
    ],
  ],
  [
    "Colour blocks",
    ["dye|wool|carpet|concrete|terracotta|stained|candle|_bed$|shulker"],
  ],
  [
    "Building blocks",
    [
      "stone|brick|slab|stairs|wall|tuff|granite|diorite|andesite|basalt|sand",
      "glass|prismarine|purpur|copper|deepslate|cinnabar|sulfur|dirt|clay|mud",
      "gravel|nether|obsidian|lantern|torch",
    ],
  ],
];

const KINDS = KIND_WORDS.map(
  ([kind, words]) => [kind, new RegExp(words.join("|"), "u")] as const,
);

export function itemKind(id: string): ItemKind {
  return (
    KINDS.find(([, pattern]) => pattern.test(id))?.[0] ?? "Everything else"
  );
}

export type Item = { readonly id: string; readonly name: string };

/** The server's shops or quests deal in these; the sheet has no picture of them. */
const UNPICTURED: readonly Item[] = [
  { id: "ender_chest", name: "Ender Chest" },
  { id: "wither_skeleton_skull", name: "Wither Skeleton Skull" },
];

/** Every item the site lists. */
export const ALL_ITEMS: readonly Item[] = [...itemSheet.items, ...UNPICTURED];

export type ItemRow = Item & {
  readonly kind: ItemKind;
  /** Null until something says what it is worth. */
  readonly price: Price | null;
  /** What server shops charge and pay for one. */
  readonly charge: number | null;
  readonly pay: number | null;
  readonly questPay: number | null;
  readonly trades: Trades | null;
  readonly shops: number;
  readonly quests: number;
};

export function itemRows(
  items: readonly Item[],
  { items: traded }: ItemTradesResponse,
): readonly ItemRow[] {
  const trades = new Map(traded.map((entry) => [entry.item, entry]));
  const prices = priceItems({
    items: items.map(({ id }) => id),
    sources: itemSources,
    trades,
    // The server will send the game's recipes; until then there are none.
    recipes: [],
  });
  return items.map(({ id, name }) => {
    const sources = itemSources(id);
    return {
      id,
      name,
      kind: itemKind(id),
      price: prices.get(id) ?? null,
      ...shopPrices(sources),
      questPay: questPay(sources),
      trades: trades.get(id) ?? null,
      shops: sources.offers.length,
      quests: sources.deliveries.length,
    };
  });
}

export const SHOWN = [
  "all",
  "priced",
  "traded",
  "sold",
  "bought",
  "wanted",
  "unpriced",
] as const;
export type Shown = (typeof SHOWN)[number];

const SHOW: Readonly<Record<Shown, (row: ItemRow) => boolean>> = {
  all: () => true,
  priced: (row) => row.price !== null,
  traded: (row) => row.trades !== null,
  sold: (row) => row.charge !== null,
  bought: (row) => row.pay !== null,
  wanted: (row) => row.quests > 0,
  unpriced: (row) => row.price === null,
};

export const SORTS = ["popular", "name", "dearest", "cheapest"] as const;
export type Sort = (typeof SORTS)[number];

/** Trades count most, then server shops, then quests. */
function popularity({ trades, shops, quests }: ItemRow): number {
  const traded = trades === null ? 0 : 10_000 + trades.trades * 100;
  return traded + (shops > 0 ? 500 : 0) + quests * 20;
}

const ORDER: Readonly<Record<Sort, (a: ItemRow, b: ItemRow) => number>> = {
  popular: (a, b) => popularity(b) - popularity(a),
  name: () => 0,
  dearest: (a, b) => (b.price?.each ?? 0) - (a.price?.each ?? 0),
  cheapest: (a, b) => (a.price?.each ?? 0) - (b.price?.each ?? 0),
};

export type ItemFilter = {
  readonly search: string;
  readonly kind: ItemKind | "all";
  readonly show: Shown;
  readonly sort: Sort;
};

/** The rows to list. Whatever the order, items without a price come last. */
export function listedItems(
  rows: readonly ItemRow[],
  { search, kind, show, sort }: ItemFilter,
): readonly ItemRow[] {
  const needle = search.trim().toLowerCase();
  return rows
    .filter(
      (row) =>
        (needle === "" || row.name.toLowerCase().includes(needle)) &&
        (kind === "all" || row.kind === kind) &&
        SHOW[show](row),
    )
    .toSorted(
      (a, b) =>
        Number(a.price === null) - Number(b.price === null) ||
        ORDER[sort](a, b) ||
        a.name.localeCompare(b.name, "en-US"),
    );
}

/** Crystals for one item: whole above 100, finer the smaller it is. */
export function formatEach(crystals: number): string {
  if (crystals < 0.01) return "<0.01";
  const digits = crystals >= 100 ? 0 : crystals >= 1 ? 1 : 2;
  return crystals.toLocaleString("en-US", { maximumFractionDigits: digits });
}
