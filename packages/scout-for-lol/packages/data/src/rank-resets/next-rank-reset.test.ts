import { describe, expect, test } from "vitest";
import {
  climbCountsFrom,
  climbResetNotice,
  nextRankReset,
  rankResetDuringClimb,
  rankResetNotice,
  rankedClosedUntil,
  serverRankResets,
} from "#src/rank-resets/next-rank-reset.ts";
import { SEASONS, getSeasonChoices } from "#src/seasons.ts";

const DECEMBER = new Date("2026-12-31T00:00Z");
const LATER = new Date("2027-02-01T00:00Z");

function climb(start: string, end: string) {
  return { startDate: new Date(start), endDate: new Date(end) };
}

describe("the next rank reset", () => {
  test("is one server's own close when only that server is asked about", () => {
    expect(nextRankReset(["AMERICA_NORTH"], DECEMBER)).toEqual({
      closesFrom: new Date("2027-01-07T07:59Z"),
      closesBy: new Date("2027-01-07T07:59Z"),
      opensAt: null,
      lastDay: "January 6",
      resetDay: "January 7",
    });
  });

  test("runs from the first server's close to the last one's", () => {
    const reset = nextRankReset(["AMERICA_NORTH", "OCEANIA"], DECEMBER);
    expect(reset?.closesFrom).toEqual(new Date("2027-01-06T12:59Z"));
    expect(reset?.closesBy).toEqual(new Date("2027-01-07T07:59Z"));
    expect(nextRankReset([], DECEMBER)).toEqual(reset);
  });

  test("states the opening only when Riot has announced it", () => {
    const reset = nextRankReset(["KOREA"], new Date("2025-12-01T00:00Z"));
    expect(reset?.opensAt).toEqual(new Date("2026-01-08T03:00Z"));
    expect(reset?.resetDay).toBe("January 8");
  });

  test("passes over a reset of only Master and above", () => {
    const reset = nextRankReset(["TURKEY"], new Date("2026-02-01T00:00Z"));
    expect(reset?.closesFrom).toEqual(new Date("2027-01-06T20:59Z"));
  });

  test("is unknown once Scout knows of no other", () => {
    expect(nextRankReset([], LATER)).toBeNull();
  });
});

describe("a climb and the yearly reset", () => {
  test("a climb that runs past the reset is told when it ends", () => {
    expect(
      climbResetNotice(climb("2026-12-20T00:00Z", "2027-01-31T00:00Z")),
    ).toBe("Ranks reset around January 6. This climb ends then.");
  });

  test.each([
    ["ends before it", "2026-12-20T00:00Z", "2027-01-06T12:00Z"],
    [
      "starts while servers change over",
      "2027-01-07T08:00Z",
      "2027-02-01T00:00Z",
    ],
    ["starts after it", "2027-01-10T00:00Z", "2027-02-01T00:00Z"],
  ])("says nothing when the climb %s", (_name, start, end) => {
    expect(climbResetNotice(climb(start, end))).toBeNull();
  });

  test.each([
    [
      "runs past the reset",
      "2026-12-20T00:00Z",
      "Riot resets ranks on January 6. Ranks from before then still count.",
    ],
    ["starts just before it", "2027-01-06T12:58Z", expect.any(String)],
    ["starts while servers change over", "2027-01-07T05:00Z", null],
  ])("a highest-rank competition that %s", (_name, start, notice) => {
    const dates = climb(start, "2027-02-01T00:00Z");
    expect(rankResetNotice("HIGHEST_RANK", dates)).toEqual(notice);
    expect(rankResetNotice("MOST_GAMES_PLAYED", dates)).toBeNull();
  });

  test("one server's climb can end on January 6 before that server closes", () => {
    const short = climb("2026-12-20T00:00Z", "2027-01-06T18:00Z");
    expect(rankResetDuringClimb(short, ["AMERICA_NORTH"])).toBeNull();
    expect(rankResetDuringClimb(short, ["OCEANIA"])).not.toBeNull();
  });

  test("no season on offer ends early", () => {
    for (const { value } of getSeasonChoices(DECEMBER)) {
      expect(climbResetNotice(SEASONS[value]), value).toBeNull();
    }
  });
});

describe("a climb that starts while servers change over", () => {
  test("counts on each server from when that one opens", () => {
    const start = new Date("2027-01-06T18:00Z");
    expect(climbCountsFrom(start, "AMERICA_NORTH")).toEqual(
      new Date("2027-01-07T20:00Z"),
    );
    expect(climbCountsFrom(start, "OCEANIA")).toEqual(
      SEASONS["2027_SEASON_1_ACT_1"].rankReset?.servers.get("OCEANIA")?.until,
    );
  });

  test.each([
    ["before the first server closes", "2027-01-06T12:58Z", null],
    ["once it has closed", "2027-01-06T12:59Z", "2027-01-07T20:00Z"],
    ["at midnight in New York", "2027-01-07T05:00Z", "2027-01-07T20:00Z"],
    ["after the last one opens", "2027-01-07T20:00Z", null],
  ])("counts in North America when it starts %s", (_name, start, from) => {
    expect(climbCountsFrom(new Date(start), "AMERICA_NORTH")).toEqual(
      from === null ? null : new Date(from),
    );
  });

  test("never counts from before its own start", () => {
    const start = new Date("2027-01-07T08:00Z");
    expect(climbCountsFrom(start, "OCEANIA")).toEqual(start);
  });

  test("is not ended by the reset of a server still to close", () => {
    const [before, after, midnight] = [
      "2027-01-06T12:58Z",
      "2027-01-06T12:59Z",
      "2027-01-07T05:00Z",
    ].map((start) =>
      rankResetDuringClimb(climb(start, "2027-02-01T00:00Z"), [
        "AMERICA_NORTH",
      ]),
    );
    expect(before).toMatchObject({ closesBy: new Date("2027-01-07T07:59Z") });
    expect(after).toBeNull();
    expect(midnight).toBeNull();
  });
});

describe("one server's resets", () => {
  test("only the regions Riot named were reset in April 2026", () => {
    const april = [
      new Date("2026-04-01T00:00Z"),
      new Date("2026-05-01T00:00Z"),
    ] as const;
    expect(serverRankResets("KOREA", ...april)).toEqual([]);
    expect(serverRankResets("BRAZIL", ...april)).toEqual([
      {
        whose: "master_and_above",
        from: new Date("2026-04-29T15:00Z"),
        until: new Date("2026-04-29T15:00Z"),
        resetDay: "April 29",
      },
    ]);
  });

  test.each([
    ["before it closes", "2027-01-07T07:58Z", null],
    ["once it closes", "2027-01-07T07:59Z", "2027-01-07T20:00Z"],
    ["until it opens", "2027-01-07T19:59Z", "2027-01-07T20:00Z"],
    ["once it opens", "2027-01-07T20:00Z", null],
  ])("ranked in North America %s", (_name, now, until) => {
    expect(rankedClosedUntil("AMERICA_NORTH", new Date(now))).toEqual(
      until === null ? null : new Date(until),
    );
  });
});
