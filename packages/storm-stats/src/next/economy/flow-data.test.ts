import { expect, test } from "vitest";
import type { EconomyFlowsResponse } from "@shepherdjerred/storm-stats/shared/next/economy.ts";
import {
  columnSeries,
  flowSides,
  inRange,
  parseRange,
  parseSource,
  totals,
} from "./flow-data.ts";

const DATA: EconomyFlowsResponse = {
  days: { first: "2026-12-01", last: "2026-12-10" },
  flows: [
    { day: "2026-12-01", category: "quests", earned: 100, spent: 0 },
    { day: "2026-12-09", category: "teleports", earned: 2, spent: 30 },
    { day: "2026-12-09", category: "locks", earned: 0, spent: 10 },
    { day: "2026-12-10", category: "misc", earned: 0, spent: 5 },
    { day: "2026-12-10", category: "rebalance", earned: 0, spent: 9000 },
  ],
};

test("unknown filters mean the usual ones", () => {
  expect([parseRange("7"), parseRange("9"), parseRange(undefined)]).toEqual([
    "7",
    "14",
    "14",
  ]);
  expect([parseSource("other"), parseSource("teleports")]).toEqual([
    "other",
    "all",
  ]);
});

test("a range ends at the last day and fills quiet days", () => {
  const { days, flows } = inRange(DATA, "7");
  expect([days[0], days.length]).toEqual(["2026-12-04", 7]);
  expect(totals(flows)).toEqual({ earned: 2, spent: 9045 });
});

test("everything leaves the rebalance out of the columns", () => {
  const { days, flows } = inRange(DATA, "all");
  const names = columnSeries(days, flows, "all").map(
    (series) => `${series.direction} ${series.name}`,
  );
  expect(names).toEqual([
    "up Quests",
    "up Travel, plots, other",
    "down Travel, plots, other",
  ]);
  expect(
    columnSeries(days, flows, "other")
      .filter((series) => series.direction === "down")
      .map((series) => series.name),
  ).toEqual(["Teleports", "Locks", "Something else"]);
});

test("the parts of travel and plots add up to it", () => {
  const { sinks } = flowSides(DATA.flows);
  const other = sinks.find((sink) => sink.name === "Travel, plots, other");
  expect(other?.value).toBe(45);
  expect(
    other && "parts" in other
      ? other.parts.map((part) => [part.name, part.value])
      : [],
  ).toEqual([
    ["Teleports", 30],
    ["Locks", 10],
    ["Something else", 5],
  ]);
});
