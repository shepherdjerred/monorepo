import { describe, expect, test } from "vitest";
import {
  ladderPointsChange,
  leaguePointsToRankLabel,
  rankLadderAxisTicks,
  rankToChartPoints,
  rankToLeaguePoints,
} from "#src/model/riot/league-points.ts";
import { RankSchema, type Rank } from "#src/model/riot/rank.ts";
import type { Region } from "#src/model/riot/league-account.ts";
import { getAllSeasons } from "#src/seasons.ts";

describe("rank ladder axis", () => {
  test("ticks sit on division floors that round-trip through rankToLeaguePoints", () => {
    const emeraldTwo = RankSchema.parse({
      tier: "emerald",
      division: 2,
      lp: 0,
      wins: 0,
      losses: 0,
    });
    const ticks = rankLadderAxisTicks();
    expect(ticks.find((tick) => tick.label === "Emerald II")).toEqual({
      leaguePoints: rankToLeaguePoints(emeraldTwo),
      label: "Emerald II",
    });
    expect(ticks.find((tick) => tick.label === "Master")).toEqual({
      leaguePoints: rankToLeaguePoints(
        RankSchema.parse({
          tier: "master",
          division: 1,
          lp: 0,
          wins: 0,
          losses: 0,
        }),
      ),
      label: "Master",
    });
  });

  test("labels a league-points value with the division floor at or below it", () => {
    const emeraldTwoForty = rankToLeaguePoints(
      RankSchema.parse({
        tier: "emerald",
        division: 2,
        lp: 40,
        wins: 10,
        losses: 8,
      }),
    );
    expect(leaguePointsToRankLabel(emeraldTwoForty)).toBe("Emerald II");
    expect(leaguePointsToRankLabel(0)).toBe("Iron IV");
  });

  test("keeps a high Master LP in Master instead of labeling it Grandmaster", () => {
    const masterFourHundred = RankSchema.parse({
      tier: "master",
      division: 1,
      lp: 400,
      wins: 80,
      losses: 60,
    });
    const grandmasterFloor = RankSchema.parse({
      tier: "grandmaster",
      division: 1,
      lp: 0,
      wins: 80,
      losses: 60,
    });
    expect(rankToLeaguePoints(masterFourHundred)).toBe(
      rankToLeaguePoints(grandmasterFloor),
    );
    expect(rankToChartPoints(masterFourHundred)).toBeLessThan(
      rankToChartPoints(grandmasterFloor),
    );
    expect(leaguePointsToRankLabel(rankToChartPoints(masterFourHundred))).toBe(
      "Master",
    );
  });
});

/** `games` is the season's total, all counted as wins. */
function ranked(
  tier: Rank["tier"],
  division: number,
  lp: number,
  games = 50,
): Rank {
  return RankSchema.parse({ tier, division, lp, wins: games, losses: 0 });
}

/** The change between two ranks held a day apart, clear of any reset. */
function lpChange(
  previous: Rank | undefined,
  next: Rank | undefined,
  from = "2026-09-01T00:00:00Z",
  to = "2026-09-02T00:00:00Z",
): number | null {
  return ladderPointsChange(
    previous && { rank: previous, at: new Date(from) },
    next && { rank: next, at: new Date(to) },
  );
}

describe("ladderPointsChange", () => {
  test.each([
    ["a win", ranked("gold", 4, 10), ranked("gold", 4, 31), 21],
    ["a promotion", ranked("gold", 4, 90), ranked("gold", 3, 10), 20],
    ["a tier promotion", ranked("gold", 1, 95), ranked("platinum", 4, 15), 20],
    ["a demotion", ranked("platinum", 4, 0), ranked("gold", 1, 75), -25],
    ["no movement", ranked("iron", 4, 0), ranked("iron", 4, 0), 0],
    ["reaching Master", ranked("diamond", 1, 90), ranked("master", 1, 11), 21],
    ["leaving Master", ranked("master", 1, 0), ranked("diamond", 1, 75), -25],
    ["within Master", ranked("master", 1, 380), ranked("master", 1, 402), 22],
    [
      "a Grandmaster cutoff with the same LP",
      ranked("master", 1, 400),
      ranked("grandmaster", 1, 400),
      0,
    ],
    [
      "falling out of Challenger",
      ranked("challenger", 1, 900),
      ranked("grandmaster", 1, 880),
      -20,
    ],
    [
      "decay between two games",
      ranked("master", 1, 500, 50),
      ranked("master", 1, 220, 51),
      -280,
    ],
    [
      "several games at once",
      ranked("silver", 2, 40, 50),
      ranked("silver", 1, 60, 57),
      120,
    ],
  ])("states %s", (_name, previous, next, change) => {
    expect(lpChange(previous, next)).toBe(change);
  });

  test("states nothing when either side is unranked", () => {
    const gold = ranked("gold", 4, 10);
    expect(lpChange(undefined, gold)).toBeNull();
    expect(lpChange(gold, undefined)).toBeNull();
    expect(lpChange(undefined, undefined)).toBeNull();
  });

  test("a lower game total is a reset whatever the dates say", () => {
    expect(
      lpChange(ranked("emerald", 2, 40, 310), ranked("gold", 1, 5, 6)),
    ).toBeNull();
  });

  test("states nothing across a yearly reset, even with as many games since", () => {
    const before = ranked("emerald", 4, 40, 6);
    const after = ranked("silver", 4, 0, 6);
    expect(
      lpChange(before, after, "2025-11-01T00:00:00Z", "2026-08-28T00:00:00Z"),
    ).toBeNull();
    expect(
      lpChange(before, after, "2026-12-20T00:00:00Z", "2027-01-09T00:00:00Z"),
    ).toBeNull();
  });

  // January 8 2026: Oceania opened at 01:00 UTC and North America at 20:00.
  test.each<[string, string, string, number | null]>([
    ["before any server", "2026-01-07T18:00Z", "2026-01-08T00:30Z", 20],
    [
      "across an Asian server's noon",
      "2026-01-07T14:00Z",
      "2026-01-08T04:00Z",
      null,
    ],
    [
      "across North America's noon",
      "2026-01-08T05:00Z",
      "2026-01-08T21:00Z",
      null,
    ],
    [
      "both while servers change",
      "2026-01-08T10:00Z",
      "2026-01-08T11:00Z",
      null,
    ],
    ["after every server", "2026-01-08T20:30Z", "2026-01-08T21:30Z", 20],
  ])("on a yearly reset's day, %s", (_name, from, to, change) => {
    const before = ranked("gold", 2, 0, 5);
    const after = ranked("gold", 2, 20, 6);
    expect(lpChange(before, after, from, to)).toBe(change);
  });

  // Oceania closes at 12:59 UTC on January 6, North America at 07:59 on 7.
  test.each([
    ["Oceania", "2027-01-06T12:30Z", "2027-01-07T01:00Z"],
    ["Oceania, opened late", "2027-01-06T12:30Z", "2027-01-20T01:00Z"],
    ["North America", "2027-01-07T07:30Z", "2027-01-07T20:00Z"],
    ["North America, opened late", "2027-01-07T07:30Z", "2027-01-20T20:00Z"],
  ])("the January 2027 reset has no change in %s", (_name, last, first) => {
    const before = ranked("emerald", 4, 40, 6);
    const after = ranked("iron", 1, 0, 6);
    expect(lpChange(before, after, last, first)).toBeNull();
  });

  test.each<[string, Region, string, number | null]>([
    ["North America at noon UTC", "AMERICA_NORTH", "2027-01-06T12:00Z", 200],
    ["North America that morning", "AMERICA_NORTH", "2027-01-06T18:00Z", 200],
    ["Oceania at noon UTC", "OCEANIA", "2027-01-06T12:00Z", 200],
    ["Oceania, once it has closed", "OCEANIA", "2027-01-06T18:00Z", null],
  ])("on January 6 2027, %s", (_name, region, at, change) => {
    const gained = ladderPointsChange(
      { rank: ranked("gold", 4, 10, 50), at: new Date("2026-12-20T00:00Z") },
      { rank: ranked("gold", 2, 10, 60), at: new Date(at) },
      region,
    );
    expect(gained).toBe(change);
  });

  test.each<[Region, number | null]>([
    ["KOREA", 20],
    ["AMERICA_NORTH", null],
  ])(
    "the April 2026 reset, which Riot did not make everywhere, in %s",
    (region, change) => {
      const gained = ladderPointsChange(
        {
          rank: ranked("grandmaster", 1, 640),
          at: new Date("2026-04-28T00:00Z"),
        },
        {
          rank: ranked("grandmaster", 1, 660, 51),
          at: new Date("2026-04-30T00:00Z"),
        },
        region,
      );
      expect(gained).toBe(change);
    },
  );

  test("acts and mid-year seasons carry rank on", () => {
    const before = ranked("gold", 4, 10, 50);
    const after = ranked("gold", 4, 31, 51);
    for (const season of getAllSeasons()) {
      const start = season.startDate.getTime();
      const across = lpChange(
        before,
        after,
        new Date(start - 1).toISOString(),
        new Date(start).toISOString(),
      );
      expect(across, season.id).toBe(
        season.rankReset?.whose === "everyone" ? null : 21,
      );
    }
  });

  test("the April 2026 reset was for Master and above only", () => {
    const across = (previous: Rank) =>
      lpChange(
        previous,
        ranked("master", 1, 0, 51),
        "2026-04-28T00:00:00Z",
        "2026-04-30T00:00:00Z",
      );
    expect(across(ranked("grandmaster", 1, 640))).toBeNull();
    expect(across(ranked("diamond", 1, 80))).toBe(20);
  });
});
