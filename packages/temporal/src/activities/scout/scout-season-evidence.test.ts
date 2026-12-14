import { describe, expect, it } from "vitest";
import { riotSourceFamily } from "./riot-source-family.ts";
import {
  currentSeasonDateClaims,
  hasIndependentSeasonSources,
  isSpecificSeasonSource,
  seasonDateClaimsFromDiff,
  sourceContainsDate,
  unsupportedSeasonDates,
} from "./scout-season-evidence.ts";

describe("riotSourceFamily", () => {
  it("classifies support.riotgames.com and legacy Riot support hosts as riot", () => {
    expect(
      riotSourceFamily(
        "https://support.riotgames.com/en-us/league-of-legends/events/league-of-legends-season-3-worlds-2026/",
      ),
    ).toBe("riot");
    expect(
      riotSourceFamily(
        "https://support-leagueoflegends.riotgames.com/hc/en-us/articles/season-2026",
      ),
    ).toBe("riot");
    expect(
      riotSourceFamily("https://www.leagueoflegends.com/en-us/news/"),
    ).toBe("riot");
    expect(
      riotSourceFamily(
        "https://wiki.leagueoflegends.com/en-us/Season_3_(Season_2026)",
      ),
    ).toBe("wiki");
    expect(riotSourceFamily("https://example.com/season-2026")).toBeUndefined();
  });
});

describe("isSpecificSeasonSource", () => {
  it("accepts specific support.riotgames.com event and gameplay articles", () => {
    expect(
      isSpecificSeasonSource(
        "https://support.riotgames.com/en-us/league-of-legends/events/league-of-legends-season-3-worlds-2026/",
      ),
    ).toBe(true);
    expect(
      isSpecificSeasonSource(
        "https://support.riotgames.com/en-us/league-of-legends/gameplay/patch-schedule-league-of-legends",
      ),
    ).toBe(true);
  });

  it("rejects generic support.riotgames.com hub and category index pages", () => {
    expect(
      isSpecificSeasonSource(
        "https://support.riotgames.com/en-us/league-of-legends/",
      ),
    ).toBe(false);
    expect(
      isSpecificSeasonSource(
        "https://support.riotgames.com/en-us/league-of-legends/events/",
      ),
    ).toBe(false);
  });

  it("preserves legacy support-leagueoflegends article specificity", () => {
    expect(
      isSpecificSeasonSource(
        "https://support-leagueoflegends.riotgames.com/hc/en-us/articles/360018987893-Patch-Schedule",
      ),
    ).toBe(true);
    expect(
      isSpecificSeasonSource(
        "https://support-leagueoflegends.riotgames.com/hc/en-us/sections/360000000001",
      ),
    ).toBe(false);
  });
});

describe("hasIndependentSeasonSources", () => {
  it("accepts one official Riot source and one wiki source", () => {
    expect(
      hasIndependentSeasonSources([
        "https://www.leagueoflegends.com/en-us/news/game-updates/patch-26-1-notes/",
        "https://wiki.leagueoflegends.com/en-us/Season_2026",
      ]),
    ).toBe(true);
  });

  it("rejects multiple URLs from only the official Riot source family", () => {
    expect(
      hasIndependentSeasonSources([
        "https://www.leagueoflegends.com/en-us/news/game-updates/patch-26-1-notes/",
        "https://support-leagueoflegends.riotgames.com/hc/en-us/articles/season-2026",
      ]),
    ).toBe(false);
  });

  it("rejects multiple URLs from only the wiki source family", () => {
    expect(
      hasIndependentSeasonSources([
        "https://wiki.leagueoflegends.com/en-us/Season_2026",
        "https://wiki.leagueoflegends.com/en-us/Patch_26.1",
      ]),
    ).toBe(false);
  });

  it("does not count an unknown origin as independent corroboration", () => {
    expect(
      hasIndependentSeasonSources([
        "https://wiki.leagueoflegends.com/en-us/Season_2026",
        "https://example.com/season-2026",
      ]),
    ).toBe(false);
  });
});

describe("season date claim extraction", () => {
  it("extracts only added dates from the seasons file diff", () => {
    const seasonsFile = "packages/scout-for-lol/packages/data/src/seasons.ts";
    expect(
      seasonDateClaimsFromDiff(
        [
          `diff --git a/${seasonsFile} b/${seasonsFile}`,
          `--- a/${seasonsFile}`,
          `+++ b/${seasonsFile}`,
          '-    endDate: new Date("2026-09-21T23:59:59-07:00"),',
          '+    endDate: new Date("2026-09-22T23:59:59-07:00"),',
          "diff --git a/packages/scout-for-lol/packages/frontend/src/data/changelog.tsx b/packages/scout-for-lol/packages/frontend/src/data/changelog.tsx",
          '+    date: "2026-08-10",',
        ].join("\n"),
        seasonsFile,
      ),
    ).toEqual(["2026-09-22"]);
  });

  it("requires the start and end dates of every season that has not ended", () => {
    expect(
      currentSeasonDateClaims(
        [
          '{ startDate: new Date("2026-01-01T00:00:00Z"), endDate: new Date("2026-02-01T23:59:59Z") },',
          '{ startDate: new Date("2026-07-29T00:00:00Z"), endDate: new Date("2026-09-22T23:59:59Z") },',
          '{ startDate: new Date("2026-09-23T00:00:00Z"), endDate: new Date("2026-11-10T23:59:59Z") },',
        ].join("\n"),
        new Date("2026-08-10T12:00:00Z"),
      ),
    ).toEqual(["2026-07-29", "2026-09-22", "2026-09-23", "2026-11-10"]);
  });
});

describe("sourceContainsDate", () => {
  it.each([
    ["2026-10-01", "Season Act II starts October 1st, 2026."],
    ["2026-10-02", "Season Act II starts October 2nd 2026."],
    ["2026-10-03", "Season Act II starts Oct 3rd, 2026."],
    ["2026-10-07", "Act II: October 7th, 2026"],
    ["2026-10-11", "Season Act II patch Oct 11th 2026."],
    ["2026-10-12", "Season Act II patch 12th October 2026."],
    ["2026-10-13", "Season Act II patch 13th Oct 2026."],
    ["2026-10-21", "Season Act II ends October 21st, 2026."],
    ["2026-10-22", "Season Act II ends October 22nd, 2026."],
    ["2026-10-23", "Season Act II ends 23rd October 2026."],
    ["2026-10-31", "Season Act II ends 31st Oct 2026."],
  ])("matches ordinal date %s in %s", (isoDate, text) => {
    expect(sourceContainsDate(text, isoDate)).toBe(true);
  });

  it("does not match a partial day number inside a two-digit ordinal day", () => {
    expect(
      sourceContainsDate("Season Act II ends 21st October 2026.", "2026-10-01"),
    ).toBe(false);
  });

  it("matches ISO dates inside ISO timestamps while rejecting trailing digits or words", () => {
    expect(
      sourceContainsDate(
        "Season Act II starts at 2026-10-07T11:00:00-07:00.",
        "2026-10-07",
      ),
    ).toBe(true);
    expect(
      sourceContainsDate("Season Act II id 2026-10-071.", "2026-10-07"),
    ).toBe(false);
    expect(
      sourceContainsDate("Season Act II tag 2026-10-07text.", "2026-10-07"),
    ).toBe(false);
  });
});

describe("unsupportedSeasonDates", () => {
  it("corroborates Worlds 2026 dates across support.riotgames.com and ordinal wiki dates", () => {
    expect(
      unsupportedSeasonDates(
        [
          {
            url: "https://support.riotgames.com/en-us/league-of-legends/events/league-of-legends-season-3-worlds-2026/",
            content: [
              "Season 3 Act 2 drops now: Worlds 2026.",
              "Start - October 7, 2026 // 11:00am PT",
              "Progress Ends - January 5, 2027 // 11:59pm PT",
            ].join("\n"),
          },
          {
            url: "https://wiki.leagueoflegends.com/en-us/Season_3_(Season_2026)",
            content: [
              "Act II: October 7th, 2026",
              "End Date January 5th, 2027",
            ].join("\n"),
          },
        ],
        ["2026-10-07", "2027-01-05"],
      ),
    ).toEqual([]);
  });

  it("requires every date claim to appear in both source families", () => {
    expect(
      unsupportedSeasonDates(
        [
          {
            url: "https://www.leagueoflegends.com/en-us/news/game-updates/patch-26-1-notes/",
            content:
              "The act runs from July 29, 2026 until September 22, 2026.",
          },
          {
            url: "https://wiki.leagueoflegends.com/en-us/Season_2026",
            content: "The act runs from 29 July 2026 until 22 September 2026.",
          },
        ],
        ["2026-07-29", "2026-09-22"],
      ),
    ).toEqual([]);
  });

  it("rejects reachable pages that do not state the claimed date", () => {
    expect(
      unsupportedSeasonDates(
        [
          {
            url: "https://www.leagueoflegends.com/en-us/news/",
            content: "Season update published September 22, 2026.",
          },
          {
            url: "https://wiki.leagueoflegends.com/en-us/",
            content: "Season update published on 2026-09-22.",
          },
        ],
        ["2026-09-22"],
      ),
    ).toEqual(["2026-09-22"]);
  });

  it("rejects an unrelated date without nearby season semantics", () => {
    expect(
      unsupportedSeasonDates(
        [
          {
            url: "https://www.leagueoflegends.com/en-us/news/game-updates/example/",
            content:
              "September 22, 2026 was this article's publication date. " +
              "x".repeat(500) +
              " The season begins later.",
          },
          {
            url: "https://wiki.leagueoflegends.com/en-us/Season_2026",
            content: "The season act ends on September 22, 2026.",
          },
        ],
        ["2026-09-22"],
      ),
    ).toEqual(["2026-09-22"]);
  });

  it("does not treat two Riot pages as independent corroboration", () => {
    expect(
      unsupportedSeasonDates(
        [
          {
            url: "https://www.leagueoflegends.com/en-us/news/a/",
            content: "September 22, 2026",
          },
          {
            url: "https://support-leagueoflegends.riotgames.com/hc/en-us/articles/b",
            content: "2026-09-22",
          },
        ],
        ["2026-09-22"],
      ),
    ).toEqual(["2026-09-22"]);
  });
});
