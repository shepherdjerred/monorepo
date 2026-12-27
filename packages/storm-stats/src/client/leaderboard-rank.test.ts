import { describe, expect, test } from "vitest";
import { isSamePlayerName } from "./components/find-me.tsx";
import { groupRows, rankRows, type ColumnAccessor } from "./sort.ts";

const alice = { name: "Alice", kills: 9, arena: "Rustworks" };
const bob = { name: "Bob", kills: 4, arena: "Colosseum" };
const cara = { name: "Cara", kills: 4, arena: "Rustworks" };
const dan = { name: "Dan", kills: 1, arena: "Colosseum" };

const accessors: Readonly<
  Record<"name" | "kills", ColumnAccessor<typeof alice>>
> = {
  name: { kind: "text", getValue: (row) => row.name },
  kills: { kind: "number", getValue: (row) => row.kills },
};

function rank(rows: readonly (typeof alice)[]) {
  return rankRows(
    rows,
    { column: "name", direction: "ascending" },
    accessors,
    (row) => row.kills,
  );
}

describe("leaderboard ranks", () => {
  test("the highest value is first, whatever order the rows are in", () => {
    const ranks = rank([dan, bob, alice]);

    expect([alice, bob, dan].map((row) => ranks.get(row))).toEqual([1, 2, 3]);
  });

  test("tied players share a place and the next place is skipped", () => {
    const ranks = rank([alice, bob, cara, dan]);

    expect([alice, bob, cara, dan].map((row) => ranks.get(row))).toEqual([
      1, 2, 2, 4,
    ]);
  });
});

test("missing observations are unranked while measured zero still earns a place", () => {
  const ranks = rankRows(
    [alice, bob, dan],
    { column: "kills", direction: "descending" },
    {
      kills: {
        kind: "number",
        getValue: (row) => (row === bob ? null : row.kills - 1),
      },
    },
    () => 0,
  );
  expect(ranks.get(alice)).toBe(1);
  expect(ranks.has(bob)).toBe(false);
  expect(ranks.get(dan)).toBe(2);
});

test("a sorted number column decides the ranks, in either direction", () => {
  const ranks = rankRows(
    [alice, dan],
    { column: "kills", direction: "ascending" },
    accessors,
    () => 0,
  );

  expect([alice, dan].map((row) => ranks.get(row))).toEqual([1, 2]);
});

describe("finding a player", () => {
  test("ignores case and surrounding spaces but not partial names", () => {
    expect(isSamePlayerName("Alice", " aLiCe ")).toBe(true);
    expect(isSamePlayerName("Alice", "Ali")).toBe(false);
  });

  test("an empty search finds nobody", () => {
    expect(isSamePlayerName("Alice", "  ")).toBe(false);
  });
});

test("groups come in label order and keep the order of their rows", () => {
  expect(groupRows([alice, dan, cara, bob], (row) => row.arena)).toEqual([
    { label: "Colosseum", rows: [dan, bob] },
    { label: "Rustworks", rows: [alice, cara] },
  ]);
});
