import { expect, test } from "vitest";
import {
  filtered,
  filtersAddress,
  foundedByWeek,
  landShares,
  memberGroups,
  ordinal,
  parseFilters,
} from "./data.ts";
import { towns } from "./fixtures.ts";

test("filters live in the address and survive a round trip", () => {
  const filters = parseFilters("?show=camps&world=frontier&sort=name&x=1");
  expect(filters).toEqual({
    show: "camps",
    world: "frontier",
    sort: "name",
    reversed: false,
  });
  expect(filtersAddress("?x=1", { ...filters, reversed: true })).toBe(
    "/towns?x=1&show=camps&world=frontier&sort=name&order=reverse",
  );
  expect(filtersAddress("?sort=name", parseFilters("?sort=nonsense"))).toBe(
    "/towns",
  );
});

const names = (search: string) =>
  filtered(towns.towns, parseFilters(search)).map(({ name }) => name);

test("filtering and sorting", () => {
  expect(names("").slice(0, 3)).toEqual([
    "Exampleton",
    "Sample <b>Harbor</b> & 50%/?#",
    "Riverbend",
  ]);
  expect(names("?world=world")).toEqual(["Riverbend"]);
  expect(names("?sort=newest")[0]).toBe("Riverbend");
  expect(names("?show=camps")).toHaveLength(17);
  expect(names("?show=all")).toHaveLength(27);
  expect(names("?order=reverse")[0]).toBe("Quietwater");
});

test("land is split into the largest towns, the rest and the camps", () => {
  const shares = landShares(towns.towns, 7);
  expect(shares.slice(7).map(({ label, claims }) => [label, claims])).toEqual([
    ["3 other towns", 7],
    ["17 camps", 51],
  ]);
  expect(shares.reduce((sum, { claims }) => sum + claims, 0)).toBe(290);
});

test("one leftover town, and towns named like the groups", () => {
  const [first, second] = towns.towns;
  const camp = towns.towns.at(-1);
  if (first === undefined || second === undefined || camp === undefined)
    throw new Error("the fixtures have towns and camps");
  const shares = landShares(
    [{ ...first, name: "others" }, { ...second, name: "camps" }, camp],
    1,
  );
  expect(shares.map(({ label }) => label)).toEqual([
    "others",
    "1 other town",
    "1 camp",
  ]);
  expect(new Set(shares.map(({ key }) => key)).size).toBe(shares.length);
});

test("groups by size and by the week of founding", () => {
  expect(memberGroups(towns.towns).map(({ value }) => value)).toEqual([
    25, 1, 1,
  ]);
  expect(foundedByWeek(towns.towns)).toEqual([
    { week: "2026-12-07", towns: 8, camps: 0 },
    { week: "2026-12-14", towns: 1, camps: 0 },
    { week: "2026-12-21", towns: 1, camps: 17 },
  ]);
});

test("places are spelled as ordinals", () => {
  expect([1, 2, 3, 4, 11, 22].map((value) => ordinal(value))).toEqual([
    "1st",
    "2nd",
    "3rd",
    "4th",
    "11th",
    "22nd",
  ]);
});
