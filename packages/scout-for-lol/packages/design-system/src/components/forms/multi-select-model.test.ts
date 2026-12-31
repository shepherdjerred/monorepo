import { describe, expect, test } from "vitest";
import {
  filterGroups,
  nextActiveIndex,
  toggleValue,
} from "./multi-select-model.ts";

const groups = [
  {
    label: "Champions",
    options: [
      { value: "kaisa", label: "Kai'Sa" },
      { value: "leona", label: "Léona" },
    ],
  },
  {
    label: "Channels",
    options: [{ value: "1", label: "#clash-night", keywords: "Events" }],
  },
];

describe("multi-select search", () => {
  test("ignores case, accents and punctuation", () => {
    for (const [query, value] of [
      ["kaisa", "kaisa"],
      ["LEONA", "leona"],
      ["clashnight", "1"],
      ["events", "1"],
    ]) {
      expect(
        filterGroups(groups, query ?? "").flatMap((g) =>
          g.options.map((o) => o.value),
        ),
      ).toEqual([value]);
    }
  });

  test("drops emptied groups and keeps everything for an empty query", () => {
    expect(filterGroups(groups, "zzz")).toEqual([]);
    expect(filterGroups(groups, "  ")).toEqual(groups);
  });
});

describe("multi-select movement", () => {
  test("clamps to the list", () => {
    expect(nextActiveIndex("ArrowUp", 0, 3)).toBe(0);
    expect(nextActiveIndex("ArrowDown", 2, 3)).toBe(2);
    expect(nextActiveIndex("PageDown", 0, 300)).toBe(10);
    expect(nextActiveIndex("End", 0, 300)).toBe(299);
  });

  test("toggles a value without reordering the rest", () => {
    expect(toggleValue(["a", "b"], "a")).toEqual(["b"]);
    expect(toggleValue(["b"], "a")).toEqual(["b", "a"]);
  });
});
