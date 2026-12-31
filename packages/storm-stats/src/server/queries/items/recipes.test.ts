import { Database } from "bun:sqlite";
import { expect, test } from "vitest";
import { storeItemRecipes } from "@shepherdjerred/storm-stats/server/details/item-recipes.ts";
import { initializeDetailSchema } from "@shepherdjerred/storm-stats/server/details/schema.ts";
import { queryItemRecipes } from "./recipes.ts";

// Every recipe here is made up.
test("an item's recipes, furnace recipes last", () => {
  const db = new Database(":memory:");
  initializeDetailSchema(db);
  storeItemRecipes(db, {
    type: "item_recipes",
    eventId: "5e5e5e5e-0000-4000-8000-000000000001",
    occurredAt: "2026-12-09T12:00:00.000Z",
    recipes: [
      {
        item: "bread",
        makes: 1,
        smelted: true,
        ingredients: [{ anyOf: ["gravel"], needs: 1 }],
      },
      {
        item: "bread",
        makes: 2,
        smelted: false,
        ingredients: [{ anyOf: ["sand", "dirt"], needs: 3 }],
      },
      {
        item: "torch",
        makes: 4,
        smelted: false,
        ingredients: [{ anyOf: ["stick"], needs: 1 }],
      },
    ],
  });

  expect(queryItemRecipes(db, "bread").recipes).toEqual([
    {
      makes: 2,
      smelted: false,
      ingredients: [{ anyOf: ["sand", "dirt"], needs: 3 }],
    },
    {
      makes: 1,
      smelted: true,
      ingredients: [{ anyOf: ["gravel"], needs: 1 }],
    },
  ]);
  expect(queryItemRecipes(db, "diamond").recipes).toEqual([]);
  db.close();
});
