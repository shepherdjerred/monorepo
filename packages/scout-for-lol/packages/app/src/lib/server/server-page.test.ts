import { describe, expect, test } from "vitest";
import { tallyDots, TALLY_DOTS } from "#src/lib/format/tally-dots.ts";
import { rank, serverFixture } from "#src/lib/server/server-fixtures.ts";
import {
  awardLines,
  CROWD_LIMIT,
  crowdOf,
  duoLine,
  duoLinkTarget,
  duoName,
  gapBehind,
  heroLines,
  ordinal,
  rungRank,
} from "#src/lib/server/server-page.ts";
import { serverPath } from "#src/lib/server/server-path.ts";
import { isServerGone } from "#src/lib/server/server-errors.ts";
import { DiscordGuildIdSchema } from "@scout-for-lol/data";

describe("the route helper", () => {
  test("names the server under /servers", () => {
    expect(serverPath(DiscordGuildIdSchema.parse("1337623164146155593"))).toBe(
      "/servers/1337623164146155593",
    );
  });
});

describe("ordinal", () => {
  test("handles the teens and the suffix cycle", () => {
    expect(
      [1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map((place) =>
        ordinal(place),
      ),
    ).toEqual([
      "1st",
      "2nd",
      "3rd",
      "4th",
      "11th",
      "12th",
      "13th",
      "21st",
      "22nd",
      "23rd",
      "101st",
      "111th",
    ]);
  });
});

describe("gapBehind", () => {
  test("counts whole divisions across a tier", () => {
    expect(gapBehind(rank("emerald", 1, 22), rank("emerald", 2, 64))).toBe(
      "one division behind",
    );
    expect(gapBehind(rank("emerald", 4, 0), rank("platinum", 1, 99))).toBe(
      "one division behind",
    );
    expect(gapBehind(rank("emerald", 3, 0), rank("platinum", 4, 0))).toBe(
      "five divisions behind",
    );
    expect(gapBehind(rank("diamond", 2, 0), rank("platinum", 4, 0))).toBe(
      "10 divisions behind",
    );
  });

  test("falls back to LP inside one division", () => {
    expect(gapBehind(rank("emerald", 2, 90), rank("emerald", 2, 64))).toBe(
      "26 LP behind",
    );
  });

  test("uses LP when either rank has no divisions", () => {
    expect(gapBehind(rank("master", 1, 220), rank("master", 1, 140))).toBe(
      "80 LP behind",
    );
    expect(gapBehind(rank("master", 1, 20), rank("diamond", 1, 99))).toBe(
      "21 LP behind",
    );
    expect(gapBehind(rank("challenger", 1, 900), rank("master", 1, 220))).toBe(
      "680 LP behind",
    );
    expect(gapBehind(rank("grandmaster", 1, 300), rank("master", 1, 310))).toBe(
      "0 LP behind",
    );
  });
});

describe("heroLines", () => {
  test("names the leader and where the viewer stands", () => {
    expect(heroLines(serverFixture().ladder)).toEqual({
      lead: "RiverQuartz leads the server at Emerald I.",
      sub: "9 players. You're 2nd, one division behind.",
    });
  });

  test("speaks to the viewer when they lead", () => {
    const [first, second, ...rest] = serverFixture().ladder;
    if (first === undefined || second === undefined) throw new Error("fixture");
    const ladder = [{ ...second, place: 1 }, { ...first, place: 2 }, ...rest];
    expect(heroLines(ladder)).toEqual({
      lead: "You lead the server at Emerald II.",
      sub: "9 players. You're 1st.",
    });
  });

  test("says nothing about the viewer when they hold no rank", () => {
    const ladder = serverFixture().ladder.map((rung) =>
      rung.isYou ? { ...rung, rank: null } : rung,
    );
    expect(heroLines(ladder).sub).toBe("9 players.");
  });

  test("has no lead when nobody is ranked, and counts one player", () => {
    const [first] = serverFixture().ladder;
    if (first === undefined) throw new Error("fixture");
    expect(heroLines([{ ...first, rank: null }])).toEqual({
      lead: undefined,
      sub: "1 player.",
    });
  });

  test("an empty server has a head count and no lead", () => {
    expect(heroLines([])).toEqual({ lead: undefined, sub: "No players yet." });
  });
});

describe("crowdOf", () => {
  test("keeps ladder order and caps the crowd", () => {
    const [first] = serverFixture().ladder;
    if (first === undefined) throw new Error("fixture");
    const many = Array.from({ length: 30 }, (_, index) => ({
      ...first,
      place: index + 1,
      playerId: index + 1,
    }));
    const crowd = crowdOf(many);
    expect(crowd).toHaveLength(CROWD_LIMIT);
    expect(crowd.map((rung) => rung.place)).toEqual(
      Array.from({ length: CROWD_LIMIT }, (_, index) => index + 1),
    );
  });
});

describe("rungRank", () => {
  test("draws a crest, a division and LP", () => {
    const [first] = serverFixture().ladder;
    if (first === undefined) throw new Error("fixture");
    expect(rungRank(first)).toEqual({
      rank: "Emerald",
      division: "I",
      leaguePoints: 22,
    });
  });

  test("leaves the division off at Master and above", () => {
    const [first] = serverFixture().ladder;
    if (first === undefined) throw new Error("fixture");
    expect(rungRank({ ...first, rank: rank("master", 1, 310) })).toEqual({
      rank: "Master",
      leaguePoints: 310,
    });
  });

  test("an unranked player has no rank to draw", () => {
    const unranked = serverFixture().ladder.at(-1);
    if (unranked === undefined) throw new Error("fixture");
    expect(rungRank(unranked)).toBeUndefined();
  });
});

describe("awardLines", () => {
  test("writes the four awards as facts and links each", () => {
    const lines = awardLines(serverFixture().awards);
    expect(lines.map((line) => [line.title, line.detail, line.to])).toEqual([
      ["Biggest climb", "Northstar, +63 LP", "/players/1"],
      ["Most games", "TidalWren, 23 games", "/players/8"],
      ["Longest streak", "Oakheart, 6 wins in a row", "/players/9"],
      [
        "Play of the week",
        "Quillon's pentakill as Yasuo",
        "/players/10/matches/NA1_5500000101",
      ],
    ]);
    expect(lines[0]?.who).toEqual({ person: "Northstar", you: true });
    expect(lines[3]?.who).toEqual({ champion: 157 });
  });

  test("leaves out every award nobody earned", () => {
    const awards = serverFixture().awards;
    expect(
      awardLines({
        ...awards,
        biggestClimb: null,
        longestStreak: null,
        playOfTheWeek: null,
      }).map((line) => line.title),
    ).toEqual(["Most games"]);
    expect(
      awardLines({
        biggestClimb: null,
        mostGames: null,
        longestStreak: null,
        playOfTheWeek: null,
      }),
    ).toEqual([]);
  });

  test("names a quadrakill, and refuses a kill count it has no word for", () => {
    const { playOfTheWeek } = serverFixture().awards;
    if (playOfTheWeek === null) throw new Error("fixture");
    const lineFor = (multiKill: number) =>
      awardLines({
        ...serverFixture().awards,
        playOfTheWeek: { ...playOfTheWeek, multiKill },
      }).find((line) => line.key === "play");
    expect(lineFor(4)?.detail).toBe("Quillon's quadrakill as Yasuo");
    expect(() => lineFor(3)).toThrow("No name for a 3-kill streak");
  });
});

describe("duos", () => {
  const [you, others] = serverFixture().duos;

  test("names the viewer first and counts games and wins", () => {
    if (you === undefined || others === undefined) throw new Error("fixture");
    expect(duoName(you)).toBe("You and RiverQuartz");
    expect(duoLine(you)).toBe("9 games together, won 6");
    expect(duoName(others)).toBe("TidalWren and Oakheart");
  });

  test("opens the viewer's partner, else the first named", () => {
    if (you === undefined || others === undefined) throw new Error("fixture");
    expect(duoLinkTarget(you)).toBe(7);
    expect(duoLinkTarget(others)).toBe(8);
  });

  test("a tally is one dot per game, wins first", () => {
    if (you === undefined) throw new Error("fixture");
    expect(tallyDots(you)).toEqual({ wins: 6, losses: 3 });
  });

  test("a long record keeps the win share in a bounded tally", () => {
    const long = serverFixture().duos[2];
    if (long === undefined) throw new Error("fixture");
    const dots = tallyDots(long);
    expect(dots.wins + dots.losses).toBe(TALLY_DOTS);
    expect(dots).toEqual({ wins: 4, losses: 8 });
  });
});

describe("isServerGone", () => {
  test("is a server the viewer cannot read, not a failed read", () => {
    expect(isServerGone({ data: { code: "NOT_FOUND" } })).toBe(true);
    expect(isServerGone({ data: { code: "FORBIDDEN" } })).toBe(true);
    expect(isServerGone({ data: { code: "SERVICE_UNAVAILABLE" } })).toBe(false);
    expect(isServerGone(new Error("offline"))).toBe(false);
  });
});
