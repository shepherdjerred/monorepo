import { describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { openSite } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import {
  ITEMS_TRADES_API,
  type ItemTradesResponse,
} from "@shepherdjerred/storm-stats/shared/next/items.ts";
import { ITEM_RECIPES_API_PATH } from "@shepherdjerred/storm-stats/shared/next/items-recipes.ts";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";

const trades: ItemTradesResponse = {
  items: [
    { item: "bread", trades: 6, quantity: 40, crystals: 240 },
    { item: "diamond", trades: 4, quantity: 8, crystals: 220 },
  ],
};

const answers = () => ({
  [ITEMS_TRADES_API]: { body: trades },
  [`${ITEM_RECIPES_API_PATH}/bread`]: { body: { recipes: [] } },
});

const heading = (name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const panel = (name: string) =>
  page.getByRole("heading", { level: 2, name, exact: true });
const item = (name: string) =>
  page.getByRole("table").getByRole("link", { name, exact: true });
const count = () => page.getByRole("status").filter({ hasText: /items?$/u });
const search = () => page.getByRole("searchbox", { name: "Item" });

const sideList = () =>
  page.getByRole("navigation", { name: "Economy sections" });
const rows = () => page.getByRole("table").getByRole("row").elements();

async function expectNoSidewaysScroll() {
  await expectAccessible();
  expect(document.documentElement.scrollWidth).toBe(window.innerWidth);
}

describe("the item prices pages", () => {
  test.each([
    ["light", 1440],
    ["dark", 390],
  ] as const)("the list and an item, in %s at %s", async (mode, width) => {
    await page.viewport(width, 900);
    const router = await openSite("/items", { mode, answers: answers() });
    await expect.element(heading("Item prices")).toBeVisible();
    await expect.element(panel("How prices work")).toBeVisible();
    await expect.element(count()).toHaveTextContent("1,476 items");
    await expect.element(item("Bread")).toBeVisible();
    await expectNoSidewaysScroll();

    await item("Bread").click();
    await expect.element(heading("Bread")).toBeVisible();
    expect(router.state.location.pathname).toBe("/items/bread");
    await expect.element(panel("NPC shops")).toBeVisible();
    await expect.element(panel("Player trades")).toBeVisible();
    await expect.element(panel("Quests that want it")).toBeVisible();
    await expect
      .element(sideList().getByRole("link", { name: "Item prices" }))
      .toHaveAttribute("aria-current", "true");
    await expectNoSidewaysScroll();
  });

  test("search and filters work from the keyboard", async () => {
    await page.viewport(1440, 900);
    const router = await openSite("/items", { answers: answers() });
    await expect.element(item("Bread")).toBeVisible();
    search().element().focus();
    await userEvent.keyboard("dragon egg");
    await expect.element(count()).toHaveTextContent("1 item");
    await expect.element(item("Dragon Egg")).toBeVisible();
    await expect.element(search()).toHaveFocus();
    expect(router.state.location.search).toEqual({ q: "dragon egg" });

    await userEvent.clear(search());
    await userEvent.tab();
    await expect
      .element(page.getByRole("combobox", { name: "Kind" }))
      .toHaveFocus();
    await userEvent.selectOptions(
      page.getByRole("combobox", { name: "Show" }),
      "traded",
    );
    await expect.element(count()).toHaveTextContent("2 items");
    await userEvent.selectOptions(
      page.getByRole("combobox", { name: "Sort by" }),
      "dearest",
    );
    expect(router.state.location.search).toEqual({
      show: "traded",
      sort: "dearest",
    });
  });

  test("opens at the filter in the address and shows more", async () => {
    await openSite("/items?show=unpriced&sort=name", { answers: answers() });
    const more = page.getByRole("button", { name: "Show more" });
    await expect.element(more).toBeVisible();
    expect(rows()).toHaveLength(41);
    await more.click();
    expect(rows()).toHaveLength(121);
  });

  test.each([
    [390, true],
    [1440, false],
  ] as const)(
    "a price from one trade says so at %s when the count is hidden",
    async (width, shown) => {
      await page.viewport(width, 900);
      const one = { item: "elytra", trades: 1, quantity: 1, crystals: 800 };
      await openSite("/items?q=elytra", {
        answers: { [ITEMS_TRADES_API]: { body: { items: [one] } } },
      });
      await expect.element(item("Elytra")).toBeVisible();
      const note = page.getByText("1 trade", { exact: true }).element();
      expect(note.checkVisibility()).toBe(shown);
    },
  );

  test("an item without a picture is listed with its price", async () => {
    await openSite("/items?q=ender chest", { answers: answers() });
    await expect.element(item("Ender Chest")).toBeVisible();
    await item("Ender Chest").click();
    await expect.element(heading("Ender Chest")).toBeVisible();
  });

  test("an item nothing prices says so", async () => {
    await page.viewport(390, 900);
    await openSite("/items/dragon_egg", { answers: answers() });
    await expect.element(heading("Dragon Egg")).toBeVisible();
    await expect
      .element(page.getByText("No price yet", { exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByRole("heading", { name: "NPC shops" }))
      .not.toBeInTheDocument();
    await expectNoSidewaysScroll();
  });

  test("an address that names no item leads back to the list", async () => {
    await openSite("/items/not_an_item", { answers: answers() });
    await expect.element(heading("Item not found")).toBeVisible();
    await expect
      .element(page.getByRole("link", { name: "See every item" }))
      .toHaveAttribute("href", "/items");
  });
});

/** The trades mark's colour, once the page has drawn it. */
const colour = () => {
  const mark = document.querySelector('[data-mark="trades"]');
  return mark === null
    ? null
    : getComputedStyle(mark).getPropertyValue("--items-mark").trim();
};

test.each([
  ["light", "#a87900"],
  ["dark", "#c28f00"],
] as const)(
  "the trades mark takes the charts' gold in %s",
  async (mode, gold) => {
    await openSite("/items/bread", { mode, answers: answers() });
    // In the app storm-theme's script sets this; the test page has no script.
    document.documentElement.dataset["stormMode"] = mode;
    await expect.poll(colour).toBe(gold);
  },
);
