import { describe, expect, test } from "vitest";
import content from "./items-content.json";
import {
  ALL_ITEMS,
  formatEach,
  itemKind,
  itemRows,
  listedItems,
  type ItemFilter,
} from "./items-list.ts";

const ITEMS = [
  { id: "sample_thing", name: "Sample Thing" },
  { id: "sample_gem", name: "Sample Gem" },
  { id: "sample_apple", name: "Sample Apple" },
  { id: "another", name: "Another" },
];

const rows = itemRows(ITEMS, {
  items: [
    { item: "sample_gem", trades: 3, quantity: 2, crystals: 100 },
    { item: "sample_apple", trades: 4, quantity: 10, crystals: 20 },
  ],
});

const names = (filter: Partial<ItemFilter>) =>
  listedItems(rows, {
    search: "",
    kind: "all",
    show: "all",
    sort: "popular",
    ...filter,
  }).map(({ name }) => name);

describe("the item list", () => {
  test("lists items without a price last, whatever the order", () => {
    const unpriced = ["Another", "Sample Thing"];
    expect(names({})).toEqual(["Sample Apple", "Sample Gem", ...unpriced]);
    expect(names({ sort: "name" })).toEqual([
      "Sample Apple",
      "Sample Gem",
      ...unpriced,
    ]);
    expect(names({ sort: "dearest" })).toEqual([
      "Sample Gem",
      "Sample Apple",
      ...unpriced,
    ]);
    expect(names({ sort: "cheapest" })).toEqual([
      "Sample Apple",
      "Sample Gem",
      ...unpriced,
    ]);
  });

  test("narrows by name, kind and what is known", () => {
    expect(names({ search: " GEM " })).toEqual(["Sample Gem"]);
    expect(names({ kind: "Food and farming" })).toEqual(["Sample Apple"]);
    expect(names({ show: "unpriced" })).toEqual(["Another", "Sample Thing"]);
    expect(names({ show: "traded", search: "thing" })).toEqual([]);
  });

  test("lists every item the shops and quests deal in, once", () => {
    const listed = ALL_ITEMS.map(({ id }) => id);
    expect(
      Object.keys(content.items).filter((id) => !listed.includes(id)),
    ).toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
  });

  test("sorts ids into kinds", () => {
    expect(itemKind("netherite_pickaxe")).toBe("Tools and armour");
    expect(itemKind("oak_log")).toBe("Wood");
    expect(itemKind("oak_sapling")).toBe("Plants");
    expect(itemKind("ender_pearl")).toBe("Everything else");
  });

  test("shows small prices finer", () => {
    expect(
      [0.001, 0.625, 2.54, 1234.5].map((each) => formatEach(each)),
    ).toEqual(["<0.01", "0.63", "2.5", "1,235"]);
  });
});

test("only wooden chests are wood", () => {
  expect(itemKind("chest")).toBe("Wood");
  expect(itemKind("trapped_chest")).toBe("Wood");
  expect(itemKind("ender_chest")).not.toBe("Wood");
});
