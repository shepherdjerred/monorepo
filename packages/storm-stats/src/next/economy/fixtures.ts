/** Made-up answers for the Economy page's browser test. */
import type {
  EconomyCategory,
  EconomyFlowsResponse,
  EconomyMarketResponse,
  EconomyWealthResponse,
} from "@shepherdjerred/storm-stats/shared/next/economy.ts";
import type { EconomyShopsResponse } from "@shepherdjerred/storm-stats/shared/next/economy/shops.ts";

const day = (n: number) =>
  new Date(Date.UTC(2026, 10, 1) + n * 86_400_000).toISOString().slice(0, 10);

const FLOWS: readonly (readonly [number, EconomyCategory, number, number])[] = [
  [40, "gifts", 500, 0],
  [44, "rebalance", 0, 40_000],
  [47, "quests", 120, 0],
  [50, "gifts", 1500, 0],
  [50, "teleports", 0, 420],
  [51, "skills", 2200, 0],
  [51, "tracks", 0, 900],
  [52, "quests", 640, 0],
  [52, "plot-rent", 0, 160],
  [53, "events", 800, 0],
  [53, "locks", 0, 40],
  [54, "shops", 300, 120],
  [54, "town-fees", 0, 250],
  [55, "arena", 90, 0],
  [55, "teleports", 0, 380],
  [56, "snd", 60, 0],
  [56, "misc", 0, 75],
  [57, "staff", 250, 0],
  [58, "quests", 410, 0],
  [59, "gifts", 1000, 0],
  [59, "teleports", 15, 510],
];

export const flows: EconomyFlowsResponse = {
  days: { first: day(12), last: day(59) },
  flows: FLOWS.map(([n, category, earned, spent]) => ({
    day: day(n),
    category,
    earned,
    spent,
  })),
};

const id = (n: number) =>
  `57040000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const wealth: EconomyWealthResponse = {
  held: 24_000,
  shares: {
    richest: 2400,
    secondToTenth: 7200,
    eleventhToThirtieth: 6000,
    everyoneElse: 5400,
    away: 3000,
  },
  players: Array.from({ length: 10 }, (_, index) => ({
    uuid: id(index + 1),
    name: `Sample_${String(index + 1)}`,
    skinHash: null,
    crystals: 2400 - index * 130,
    townName: index % 3 === 2 ? null : `Sampleton ${String(index + 1)}`,
  })),
  towns: [
    { name: "Sampleton", crystals: 5200 },
    { name: "Example Hollow", crystals: 3100 },
    { name: "Placeholder Point", crystals: 900 },
  ],
  homes: { town: 14, camp: 6, none: 10 },
};

const item = (
  material: string,
  trades: number,
  quantity: number,
  crystals: number,
) => ({
  material,
  trades,
  bought: trades - 1,
  sold: 1,
  quantity,
  crystals,
});

const line = (material: string, prices: readonly number[]) => ({
  material,
  kind: "catalog" as const,
  direction: "buy" as const,
  days: prices.map((price, index) => ({ day: day(35 + index * 4), price })),
});

export const market: EconomyMarketResponse = {
  windowDays: 30,
  chestShops: 6,
  trades: 71,
  kinds: [
    { kind: "catalog", trades: 40, crystals: 2100 },
    { kind: "admin", trades: 25, crystals: 640 },
    { kind: "chest", trades: 6, crystals: 75 },
  ],
  items: [
    item("diamond", 18, 80, 2300),
    item("golden_carrot", 9, 8, 200),
    item("potato", 8, 128, 100),
    item("oak_log", 7, 128, 80),
    item("cookie", 6, 80, 70),
    item("stone_bricks", 6, 64, 64),
    item("carrot", 5, 128, 50),
    item("cobblestone", 5, 64, 45),
    item("string", 4, 32, 44),
    item("saddle", 3, 1, 40),
  ],
  prices: [
    line("diamond", [31, 30, 30, 29, 28]),
    line("golden_carrot", [24, 24, 24, 24, 24]),
    line("potato", [0.6, 0.7, 0.9, 0.8, 0.8]),
    line("oak_log", [0.8, 0.8, 0.7, 0.6, 0.6]),
  ],
};

export const shops: EconomyShopsResponse = {
  windowDays: 30,
  busiest: [
    {
      shopId: 1,
      owner: { kind: "town", name: "Sampleton" },
      material: "bread",
      special: false,
      trades: 9,
      crystals: 90,
    },
  ],
  listings: Array.from({ length: 12 }, (_, index) => ({
    shopId: index + 1,
    owner: {
      kind: "player" as const,
      uuid: id(1),
      name: "Sample_1",
      skinHash: null,
    },
    material: "oak_log",
    special: index === 1,
    quantity: 16,
    buyPrice: 12 + index,
    sellPrice: index === 0 ? 4 : null,
    stock: index,
  })),
};
