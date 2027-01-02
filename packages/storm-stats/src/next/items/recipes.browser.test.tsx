import { describe, expect, test } from "vitest";
import { page } from "vitest/browser";
import { openSite } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import { ITEMS_TRADES_API } from "@shepherdjerred/storm-stats/shared/next/items.ts";
import {
  ITEM_RECIPES_API_PATH,
  type ItemRecipesResponse,
} from "@shepherdjerred/storm-stats/shared/next/items/recipes.ts";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";

// Every recipe here is made up.
const made: ItemRecipesResponse = {
  recipes: [
    {
      makes: 2,
      smelted: false,
      ingredients: [
        { anyOf: ["apple", "carrot"], needs: 2 },
        { anyOf: ["sugar"], needs: 1 },
      ],
    },
    {
      makes: 1,
      smelted: true,
      ingredients: [{ anyOf: ["oak_log", "birch_log", "sand"], needs: 1 }],
    },
  ],
};

const answers = (recipes: ItemRecipesResponse) => ({
  [ITEMS_TRADES_API]: { body: { items: [] } },
  [`${ITEM_RECIPES_API_PATH}/bread`]: { body: recipes },
});

const panel = () =>
  page.getByRole("heading", { level: 2, name: "How to make it" });
const link = (name: string) =>
  page.getByRole("link", { name, exact: true }).first();

describe("an item's recipes", () => {
  test.each([
    ["light", 1440],
    ["dark", 390],
  ] as const)("lists each way to make it, in %s at %s", async (mode, width) => {
    await page.viewport(width, 900);
    await openSite("/items/bread", { mode, answers: answers(made) });
    await expect.element(panel()).toBeVisible();
    await expect.element(page.getByText("Makes 2")).toBeVisible();
    await expect.element(page.getByText("In a furnace, makes 1")).toBeVisible();
    await expect.element(link("Apple")).toHaveAttribute("href", "/items/apple");
    await expect.element(link("Carrot")).toBeVisible();
    await expect
      .element(
        page.getByRole("listitem").filter({ hasText: "or 2 others" }).last(),
      )
      .toBeVisible();
    await expectAccessible();
    expect(document.documentElement.scrollWidth).toBe(window.innerWidth);
  });

  test("an item with no recipe has no panel", async () => {
    await openSite("/items/bread", { answers: answers({ recipes: [] }) });
    await expect
      .element(page.getByRole("heading", { level: 1, name: "Bread" }))
      .toBeVisible();
    await expect
      .element(page.getByText("Loading recipes"))
      .not.toBeInTheDocument();
    await expect.element(panel()).not.toBeInTheDocument();
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  });
});
