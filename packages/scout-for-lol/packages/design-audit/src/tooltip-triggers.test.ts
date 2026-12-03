import { expect, test } from "vitest";
import { tooltipTriggerSamples } from "./tooltip-triggers.ts";

test("one sample per kind of tooltip, the first in page order", () => {
  expect(
    tooltipTriggerSamples([
      "rune/8112",
      "summoner-spell/4",
      "rune/8126",
      "item/3118",
      "summoner-spell/14",
      "champion/Ahri",
      "item/3157",
    ]),
  ).toEqual(["rune/8112", "summoner-spell/4", "item/3118", "champion/Ahri"]);
});

test("a page with no triggers has no samples", () => {
  expect(tooltipTriggerSamples([])).toEqual([]);
});
