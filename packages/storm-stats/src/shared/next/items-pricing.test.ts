import { describe, expect, test } from "vitest";
import type { ItemSources, ShopOffer } from "./items-catalog.ts";
import {
  priceItems,
  questPay,
  shopPrices,
  type Recipe,
  type Trades,
} from "./items-pricing.ts";

function offer(buy: number | null, sell: number | null): ShopOffer {
  return { shop: "Sample", quantity: 4, buy, sell, dailyLimit: null };
}

const SHOPS: Readonly<Record<string, readonly ShopOffer[]>> = {
  diamond: [offer(300, 100)],
  oak_log: [offer(16, 2), offer(20, 4)],
  emerald: [offer(null, 8)],
  torch: [offer(8, null)],
  apple: [offer(40, 40)],
};

const sources = (id: string): ItemSources => ({
  offers: SHOPS[id] ?? [],
  deliveries: [],
});

const traded = (
  trades: number,
  quantity: number,
  crystals: number,
): Trades => ({
  trades,
  quantity,
  crystals,
});

function recipe(
  item: string,
  makes: number,
  ...ingredients: (readonly [number, ...string[]])[]
): Recipe {
  return {
    item,
    makes,
    smelted: false,
    ingredients: ingredients.map(([needs, ...anyOf]) => ({ anyOf, needs })),
  };
}

function price(
  items: readonly string[],
  trades: ReadonlyMap<string, Trades> = new Map(),
  recipes: readonly Recipe[] = [],
) {
  return priceItems({ items, sources, trades, recipes });
}

describe("item pricing", () => {
  test("a shop's offer gives halfway, at least, or up to", () => {
    expect(shopPrices(sources("oak_log"))).toEqual({ charge: 4, pay: 1 });
    const prices = price(["oak_log", "emerald", "torch", "stone"]);
    expect(prices.get("oak_log")).toMatchObject({ each: 2.5, bound: "about" });
    expect(prices.get("emerald")).toMatchObject({ each: 2, bound: "floor" });
    expect(prices.get("torch")).toMatchObject({ each: 2, bound: "ceiling" });
    expect(prices.has("stone")).toBe(false);
  });

  test("enough trades outrank the shops, except for diamonds", () => {
    const prices = price(
      ["apple", "torch", "string", "diamond"],
      new Map([
        ["apple", traded(3, 10, 70)],
        ["torch", traded(2, 10, 70)],
        ["string", traded(1, 5, 5)],
        ["diamond", traded(17, 1, 28)],
      ]),
    );
    expect(prices.get("apple")).toMatchObject({ each: 7, basis: "trades" });
    expect(prices.get("torch")).toMatchObject({ each: 2, basis: "shops" });
    // With nothing else to go on, one trade is the price.
    expect(prices.get("string")).toMatchObject({ each: 1, basis: "trades" });
    expect(prices.get("diamond")).toMatchObject({ each: 50, basis: "shops" });
  });

  test("a similar item copies its model's price", () => {
    const prices = price(["oak_log", "birch_log", "granite"]);
    expect(prices.get("birch_log")).toMatchObject({
      each: 2.5,
      basis: "similar",
    });
    expect(prices.has("granite")).toBe(false);
  });

  test("a recipe adds up its cheapest ingredients, down a chain", () => {
    const prices = price(
      ["oak_log", "diamond", "oak_planks", "stick", "diamond_pickaxe", "egg"],
      new Map(),
      [
        recipe("diamond_pickaxe", 1, [3, "diamond"], [2, "stick"]),
        recipe("stick", 4, [2, "oak_planks"]),
        recipe("oak_planks", 4, [1, "diamond", "oak_log"]),
        // Nothing prices an egg, so what needs one stays unpriced.
        recipe("oak_log", 1, [1, "egg"]),
      ],
    );
    expect(prices.get("oak_planks")).toMatchObject({
      each: 0.625,
      basis: "recipe",
      made: { makes: 4, parts: [{ item: "oak_log", needs: 1 }] },
    });
    expect(prices.get("stick")?.each).toBeCloseTo(0.3125);
    expect(prices.get("diamond_pickaxe")?.each).toBeCloseTo(150.625);
    expect(prices.get("oak_log")?.basis).toBe("shops");
  });

  test("a quest pays only for what it asks alone", () => {
    const delivery = { quest: "Sample", quantity: 4 };
    expect(
      questPay({
        offers: [],
        deliveries: [
          { ...delivery, pays: 20, alone: true },
          { ...delivery, pays: 400, alone: false },
        ],
      }),
    ).toBe(5);
    expect(questPay(sources("torch"))).toBeNull();
  });
});
