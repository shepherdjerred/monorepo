import { describe, expect, test } from "vitest";
import {
  againstPanel,
  championRows,
  compareLead,
  compareTitle,
  latelyPanel,
  percentOf,
  rankPanel,
  tallyResults,
  togetherPanel,
} from "#src/lib/compare/compare.ts";
import { compareFailure } from "#src/lib/compare/compare-errors.ts";
import { compareFixture } from "#src/lib/compare/compare-fixtures.ts";
import { comparePath, matchPath } from "#src/lib/compare/compare-paths.ts";

describe("compare title and lead", () => {
  test("names the viewer as you, first", () => {
    expect(compareTitle(compareFixture())).toBe("You and RiverQuartz");
    const swapped = compareFixture();
    expect(
      compareTitle({
        ...swapped,
        left: { ...swapped.right, isYou: false },
        right: { ...swapped.left, isYou: true },
      }),
    ).toBe("You and RiverQuartz");
  });

  test("names both when the viewer is neither", () => {
    const data = compareFixture();
    expect(
      compareTitle({ ...data, left: { ...data.left, isYou: false } }),
    ).toBe("Northstar and RiverQuartz");
  });

  test("says how far apart the ranks are, then how they did together", () => {
    expect(compareLead(compareFixture())).toBe(
      "RiverQuartz is one division ahead. You've won 6 of 9 together.",
    );
  });

  test("leaves out the half it has nothing for", () => {
    const data = compareFixture();
    expect(
      compareLead({
        ...data,
        together: { games: 0, wins: 0, matches: [] },
      }),
    ).toBe("RiverQuartz is one division ahead.");
    expect(compareLead({ ...data, right: { ...data.right, rank: null } })).toBe(
      "You've won 6 of 9 together.",
    );
    expect(
      compareLead({
        ...data,
        left: { ...data.left, isYou: false },
        right: { ...data.right, rank: null },
      }),
    ).toBe("They've won 6 of 9 together.");
  });
});

describe("rank panel", () => {
  test("gives the LP gap and a track between the two divisions", () => {
    const panel = rankPanel(compareFixture());
    expect(panel?.lead).toBe("RiverQuartz is 58 LP ahead");
    expect(panel?.track?.divisions).toEqual(["Emerald II", "Emerald I"]);
    expect(panel?.track?.ticks).toEqual([50]);
    expect(panel?.track?.pins).toEqual([
      { side: "left", percent: 32, lp: 64 },
      { side: "right", percent: 61, lp: 22 },
    ]);
    expect(panel?.track?.gap).toEqual({ from: 32, width: 29 });
  });

  test("is absent while either person has no rank", () => {
    const data = compareFixture();
    expect(rankPanel({ ...data, left: { ...data.left, rank: null } })).toBe(
      undefined,
    );
  });
});

describe("lately panel", () => {
  test("says who won more of the same number of games", () => {
    const panel = latelyPanel(compareFixture());
    expect(panel?.lead).toBe("RiverQuartz won one more of the last 20");
    expect(panel?.rows.map((row) => row.summary)).toEqual([
      "Won 12 of 20",
      "Won 13 of 20",
    ]);
  });

  test("says you for the viewer, and a number for a bigger lead", () => {
    const data = compareFixture();
    expect(
      latelyPanel({
        ...data,
        left: { ...data.left, form: { games: 20, wins: 16 } },
      })?.lead,
    ).toBe("You won 3 more of the last 20");
  });

  test("states a tie, and says nothing across different game counts", () => {
    const data = compareFixture();
    expect(
      latelyPanel({
        ...data,
        right: { ...data.right, form: { games: 20, wins: 12 } },
      })?.lead,
    ).toBe("Both won 12 of the last 20");
    expect(
      latelyPanel({
        ...data,
        right: { ...data.right, form: { games: 8, wins: 5 } },
      })?.lead,
    ).toBeUndefined();
  });

  test("lists only the person who has games, and is absent with none", () => {
    const data = compareFixture();
    expect(
      latelyPanel({ ...data, right: { ...data.right, form: null } })?.rows,
    ).toHaveLength(1);
    expect(
      latelyPanel({
        ...data,
        left: { ...data.left, form: null },
        right: { ...data.right, form: null },
      }),
    ).toBeUndefined();
  });

  test("a tally puts the wins first", () => {
    expect(tallyResults(2, 3)).toEqual(["win", "win", "loss"]);
  });
});

describe("together panel", () => {
  test("reads oldest first, with the record in words", () => {
    const panel = togetherPanel(compareFixture());
    expect(panel?.lead).toBe("Won 6 of 9 on the same team");
    expect(panel?.results).toHaveLength(9);
    expect(panel?.results.filter((result) => result === "win")).toHaveLength(6);
    // The endpoint lists newest first; the strip reads oldest first.
    expect(panel?.results.join(" ")).toBe(
      "win loss win loss win win loss win win",
    );
    expect(panel?.seeAll).toBe("See those 9 games");
    expect(panel?.label).toBe("9 games together: 6 wins and 3 losses.");
  });

  test("names the newest twenty when there are more games than it lists", () => {
    const data = compareFixture();
    const [first] = data.together.matches;
    if (first === undefined) throw new Error("The fixture has games together");
    const matches = Array.from({ length: 20 }, () => first);
    const panel = togetherPanel({
      ...data,
      together: { games: 31, wins: 18, matches },
    });
    expect(panel?.seeAll).toBe("See the latest 20 games");
  });

  test("is absent when they never played together", () => {
    expect(
      togetherPanel({
        ...compareFixture(),
        together: { games: 0, wins: 0, matches: [] },
      }),
    ).toBeUndefined();
  });
});

describe("against panel", () => {
  test("counts each side's wins", () => {
    const panel = againstPanel(compareFixture());
    expect(panel?.sub).toBe("3 games on opposite teams.");
    expect(panel?.left.wins).toBe(1);
    expect(panel?.right.wins).toBe(2);
    expect(panel?.label).toBe("Northstar 1, RiverQuartz 2.");
  });

  test("is absent when they never met", () => {
    expect(againstPanel({ ...compareFixture(), against: [] })).toBe(undefined);
  });
});

describe("champions", () => {
  test("shows whole-number rates with their game counts", () => {
    const [ahri, jinx] = championRows(compareFixture());
    expect(ahri?.bars.map((bar) => bar.percent)).toEqual([61, 65]);
    expect(ahri?.bars.map((bar) => bar.games)).toEqual([41, 34]);
    expect(ahri?.bars[0]?.label).toBe("Northstar: 61%, 41 games");
    expect(jinx?.bars.map((bar) => bar.percent)).toEqual([33, 59]);
  });

  test("marks fewer than ten games as a small sample", () => {
    const [, jinx] = championRows(compareFixture());
    expect(jinx?.bars.map((bar) => bar.smallSample)).toEqual([true, false]);
  });

  test("percentages round to whole numbers", () => {
    expect(percentOf(1, 3)).toBe(33);
    expect(percentOf(2, 3)).toBe(67);
  });
});

describe("compare paths and failures", () => {
  test("build the URLs the routes serve", () => {
    expect(comparePath(3, 7)).toBe("/compare/3/7");
    expect(matchPath(3, "NA1_1")).toBe("/players/3/matches/NA1_1");
  });

  test("tell a missing player from a retryable failure", () => {
    expect(compareFailure({ data: { code: "NOT_FOUND" } })).toBe("not_found");
    expect(compareFailure({ data: { code: "BAD_REQUEST" } })).toBe(
      "same_person",
    );
    expect(compareFailure({ data: { code: "FORBIDDEN" } })).toBe("unavailable");
    expect(compareFailure(new Error("offline"))).toBe("unavailable");
  });
});
