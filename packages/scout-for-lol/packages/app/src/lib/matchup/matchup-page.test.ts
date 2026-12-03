import { describe, expect, test } from "vitest";
import { matchupFixture, NOW_MS } from "#src/lib/matchup/matchup-fixtures.ts";
import {
  agoText,
  aheadLine,
  laneLine,
  recentDetail,
  recentRow,
  recordLead,
} from "#src/lib/matchup/matchup-page.ts";
import { matchupPath } from "#src/lib/matchup/matchup-path.ts";

const DAY_MS = 86_400_000;

describe("matchupPath", () => {
  test("names the champion, the lane and the opponent", () => {
    expect(matchupPath(103, 134, "middle")).toBe(
      "/champions/103/middle/vs/134",
    );
    expect(matchupPath(134, 103, "adc")).toBe("/champions/134/adc/vs/103");
  });
});

describe("laneLine", () => {
  test("names the lane the way the rest of Scout does", () => {
    expect(laneLine("middle")).toBe("Mid lane");
    expect(laneLine("jungle")).toBe("Jungle lane");
    expect(laneLine("adc")).toBe("ADC lane");
  });
});

describe("agoText", () => {
  test.each([
    [0, "today"],
    [1, "yesterday"],
    [2, "2 days ago"],
    [13, "13 days ago"],
    [14, "2 weeks ago"],
    [59, "8 weeks ago"],
  ])("%d days is %s", (days, text) => {
    expect(agoText(NOW_MS - days * DAY_MS, NOW_MS)).toBe(text);
  });

  test("a game older than that is dated, so the line stays put", () => {
    const played = Date.UTC(2026, 0, 1, 11);
    expect(agoText(played, played + 90 * DAY_MS)).toBe("Jan 1, 2026");
    expect(agoText(played, played + 400 * DAY_MS)).toBe("Jan 1, 2026");
  });

  test("a game from the future reads as today", () => {
    expect(agoText(NOW_MS + DAY_MS, NOW_MS)).toBe("today");
  });
});

describe("records", () => {
  const matchup = matchupFixture();

  test("leads with the record and its game count", () => {
    expect(recordLead(matchup.you, "you")).toBe("You've won 1 of 5");
    expect(recordLead(matchup.friends, "friends")).toBe(
      "Friends have won 3 of 8",
    );
  });

  test("ahead at 15 minutes counts only the games with a 15:00 frame", () => {
    expect(aheadLine(matchup.you)).toBe("Ahead at 15 minutes in 1 of 5.");
    expect(aheadLine(matchup.friends)).toBe("Ahead at 15 minutes in 5 of 7.");
  });

  test("has no ahead line when no game has a 15:00 frame", () => {
    expect(
      aheadLine({ games: 3, wins: 2, ahead15: { games: 0, ahead: 0 } }),
    ).toBeUndefined();
  });
});

describe("recent games", () => {
  const [lost, won, unknown] = matchupFixture().recent;
  if (lost === undefined || won === undefined || unknown === undefined) {
    throw new Error("The fixture has three recent games");
  }

  test("say when and where the game stood at 15 minutes", () => {
    expect(recentDetail(lost, NOW_MS)).toBe("2 days ago, behind at 15 minutes");
    expect(recentDetail(won, NOW_MS)).toBe("9 days ago, ahead at 15 minutes");
  });

  test("leave out the standing a game has no 15:00 frame for", () => {
    expect(recentDetail(unknown, NOW_MS)).toBe("2 weeks ago");
  });

  test("become a sentence row with the scoreline and LP change", () => {
    expect(recentRow(lost, 103, NOW_MS)).toEqual({
      result: "loss",
      champion: 103,
      kda: { kills: 4, deaths: 5, assists: 5 },
      lpChange: -19,
      detail: "2 days ago, behind at 15 minutes",
    });
  });

  test("have no LP change where none is recorded", () => {
    expect(recentRow(unknown, 103, NOW_MS)).not.toHaveProperty("lpChange");
  });
});
