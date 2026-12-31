import { describe, expect, test } from "vitest";
import content from "@shepherdjerred/storm-stats/shared/next/items-content.json";
import { itemSources } from "@shepherdjerred/storm-stats/shared/next/items-catalog.ts";
import { readPriceContent } from "./content.ts";

describe("the committed price content", () => {
  test("is what the shops and quests say now", async () => {
    expect(content).toEqual(await readPriceContent());
  });

  test("reads a shop's offer and a delivery quest", () => {
    expect(itemSources("bread").offers).toContainEqual(
      expect.objectContaining({
        shop: "Bobert's Bakery",
        quantity: 8,
        buy: 32,
        sell: null,
      }),
    );
    expect(itemSources("iron_ingot").deliveries.length).toBeGreaterThan(0);
    expect(itemSources("no_such_item")).toEqual({
      offers: [],
      deliveries: [],
    });
  });
});
