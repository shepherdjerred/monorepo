import { expect, test } from "vitest";
import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { formatTitleIdentifier } from "./format.ts";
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

test("the game's ids read as names", () => {
  expect(
    ["tnt_minecart", "minecraft:plains", "tnt", "cherry_grove"].map((id) =>
      inWords(id),
    ),
  ).toEqual(["TNT minecart", "Plains", "TNT", "Cherry grove"]);
  expect(
    ["TNT_MINECART", "minecraft:snowy_plains"].map((id) =>
      formatTitleIdentifier(id),
    ),
  ).toEqual(["TNT Minecart", "Snowy Plains"]);
});
