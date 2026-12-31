import { describe, expect, it } from "vitest";
import { amountCents, checkDraft, type DraftItem } from "./split-draft.ts";

function item(amount: string, over: Partial<DraftItem> = {}): DraftItem {
  return { id: "1", item: "Mug", sku: "", category: "Home", amount, ...over };
}

describe("checkDraft", () => {
  it("accepts items that add up to the cent", () => {
    expect(checkDraft([item("0.10"), item("0.20")], -0.3)).toMatchObject({
      isReady: true,
      splits: [{ amount: 0.1 }, { amount: 0.2 }],
    });
  });

  it("says how far off the items are", () => {
    expect(checkDraft([item("5")], -12.5)).toEqual({
      isReady: false,
      problem: "$7.50 is not in an item yet.",
    });
    expect(checkDraft([item("13")], -12.5)).toEqual({
      isReady: false,
      problem: "The items add up to $0.50 too much.",
    });
  });

  it("wants a name, a category and an amount", () => {
    for (const over of [{ item: " " }, { category: "" }, { amount: "ten" }]) {
      expect(checkDraft([item("1", over)], -1).isReady).toBe(false);
    }
  });
});

it("reads only amounts of money", () => {
  expect(["1", "1.2", " 19.99 "].map((text) => amountCents(text))).toEqual([
    100, 120, 1999,
  ]);
  for (const text of ["", "-1", "1.234", "1e3"]) {
    expect(amountCents(text)).toBeNull();
  }
});
