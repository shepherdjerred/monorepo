import { expect, test } from "vitest";
import { withArticle } from "./format-names.ts";

test("an item takes a, an or nothing", () => {
  expect(
    ["netherite sword", "iron sword", "elytra", "netherite boots"].map((name) =>
      withArticle(name),
    ),
  ).toEqual([
    "a netherite sword",
    "an iron sword",
    "an elytra",
    "netherite boots",
  ]);
  expect(withArticle("diamond leggings")).toBe("diamond leggings");
});
