import { describe, expect, test } from "vitest";
import { formatScoutQl } from "#src/model/scoutql/editor/format.ts";
import { lintScoutQl } from "#src/model/scoutql/editor/lint.ts";
import { compileScoutQl } from "#src/model/scoutql/parse/compile.ts";
import {
  myWeekPreset,
  summarizeMyWeek,
} from "#src/model/scoutql/presets/my-week.ts";

function row(
  label: string,
  wins: number,
  games: number,
  lpGained: number | null,
) {
  return {
    label,
    values: Object.entries({ wins, games, lp_gained: lpGained }).map(
      ([column, value]) => ({ column, value }),
    ),
  };
}

describe("myWeekPreset", () => {
  test.each(["Northstar#NA1", "O'Brien the 2nd#0001", "Ünï çødé#한국"])(
    "is an ordinary, canonical query for %s",
    (riotId) => {
      const { query } = myWeekPreset(riotId);
      expect(lintScoutQl(query)).toEqual([]);
      expect(formatScoutQl(query)).toBe(query);
      const plan = compileScoutQl(query);
      expect(plan.playerRefs).toEqual([riotId]);
      expect(plan.render.kind).toBe("LEADERBOARD");
    },
  );

  test.each(["Northstar", "#NA1", "Northstar#", "a#b#c", ""])(
    "refuses %j, which a rename could empty",
    (name) => {
      expect(() => myWeekPreset(name)).toThrow("full Riot ID");
    },
  );
});

describe("summarizeMyWeek", () => {
  test("adds up every champion and names the one with the most wins", () => {
    expect(
      summarizeMyWeek([
        row("Ahri", 7, 11, 52),
        row("Lux", 5, 7, -14),
        row("Teemo", 0, 2, null),
      ]),
    ).toEqual({ wins: 12, games: 20, lpGained: 38, bestChampion: "Ahri" });
  });

  test("an unknown LP change is not 0, and no win has no best champion", () => {
    expect(summarizeMyWeek([row("Lux", 0, 3, null)])).toEqual({
      wins: 0,
      games: 3,
      lpGained: null,
      bestChampion: null,
    });
    expect(summarizeMyWeek([])).toEqual({
      wins: 0,
      games: 0,
      lpGained: null,
      bestChampion: null,
    });
  });

  test("gives no totals for a list that may be cut off", () => {
    const champions = Array.from({ length: 25 }, (_, index) =>
      row(`Champion ${index.toString()}`, 1, 1, null),
    );
    expect(summarizeMyWeek(champions)).toBeNull();
    expect(summarizeMyWeek(champions.slice(1))).toMatchObject({ wins: 24 });
  });

  test("a row from another report fails", () => {
    expect(() => summarizeMyWeek([{ label: "Lux", values: [] }])).toThrow(
      "A My week row has no",
    );
  });
});
