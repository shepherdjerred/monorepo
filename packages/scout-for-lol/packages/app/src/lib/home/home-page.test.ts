import { describe, expect, test } from "vitest";
import {
  HOME_NOW,
  MIDNIGHT,
  RIFT,
  homeFixture,
} from "#src/lib/home/home-fixtures.ts";
import {
  allGuildIds,
  challengeLines,
  climberRows,
  feedLine,
  homeHero,
  toggleGuild,
  visibleFeed,
  youLines,
  type HomeData,
} from "#src/lib/home/home-page.ts";

const NOW_MS = HOME_NOW.getTime();

function feed(index: number): HomeData["feed"][number] {
  const item = homeFixture().feed[index];
  if (item === undefined)
    throw new Error(`No fixture feed line ${index.toString()}`);
  return item;
}

type You = NonNullable<HomeData["you"]>;

function streakOf(
  you: You,
  games: number,
  result: "win" | "loss",
  atLeast = false,
): You {
  return {
    ...you,
    form: { games: 20, wins: 9, streak: { result, games, atLeast } },
  };
}

function oneGame(you: You, wins: number): You {
  return { ...you, form: { games: 1, wins, streak: null } };
}

describe("homeHero", () => {
  test("greets by name and names the friend in a game", () => {
    const hero = homeHero(homeFixture(), HOME_NOW);
    expect(hero.title).toBe("Hi, Northstar");
    expect(hero.live).toEqual({
      lead: "RiverQuartz is in a game right now.",
      sub: "Playing Ahri in mid, 6 minutes in.",
      championId: 103,
      to: "/live/NA1_5500000777",
    });
  });

  test("is only a greeting when nobody is in a game", () => {
    expect(homeHero(homeFixture({ live: null }), HOME_NOW)).toEqual({
      title: "Hi, Northstar",
      live: null,
    });
  });

  test("says several friends are in the game together", () => {
    const live = homeFixture().live;
    if (live === null) throw new Error("The fixture has a live game");
    const [first] = live.friends;
    if (first === undefined) throw new Error("The fixture has a friend");
    const friends = [
      first,
      { ...first, playerId: 8, alias: "Quillon", championId: 222 },
      { ...first, playerId: 9, alias: "Halcyon", championId: 40 },
    ];
    const hero = homeHero(
      homeFixture({ live: { ...live, friends } }),
      HOME_NOW,
    );
    expect(hero.live?.lead).toBe(
      "RiverQuartz and 2 friends are in a game right now.",
    );
    expect(hero.live?.sub).toBe("Playing Ahri, Jinx and Janna, 6 minutes in.");
  });

  test("leads with the viewer only when no friend is in their game", () => {
    const live = homeFixture().live;
    if (live === null) throw new Error("The fixture has a live game");
    const friends = live.friends.map((friend) => ({ ...friend, isYou: true }));
    const hero = homeHero(
      homeFixture({ live: { ...live, friends } }),
      HOME_NOW,
    );
    expect(hero.live?.lead).toBe("You are in a game right now.");
  });
});

describe("server chips", () => {
  const all = allGuildIds(homeFixture().guilds);

  test("start with every server on", () => {
    expect([...all]).toEqual([RIFT, MIDNIGHT]);
  });

  test("a line shows when any of its servers is on", () => {
    const lines = homeFixture().feed;
    const onlyRift = new Set([RIFT]);
    const names = visibleFeed(lines, onlyRift).map((line) => line.alias);
    // Oakheart is in both servers; TidalWren and Quillon only in Midnight.
    expect(names).toEqual(["RiverQuartz", "Oakheart", "Halcyon"]);
    expect(visibleFeed(lines, all)).toHaveLength(lines.length);
  });

  test("toggling flips a server, and the last one on stays on", () => {
    const withoutMidnight = toggleGuild(all, MIDNIGHT);
    expect([...withoutMidnight]).toEqual([RIFT]);
    expect([...toggleGuild(withoutMidnight, RIFT)]).toEqual([RIFT]);
    expect([...toggleGuild(withoutMidnight, MIDNIGHT)].toSorted()).toEqual(
      [RIFT, MIDNIGHT].toSorted(),
    );
  });
});

describe("feedLine", () => {
  test("a game is a sentence with the score, and says when it was with you", () => {
    const line = feedLine(feed(0), NOW_MS);
    expect(line.lead).toBe("RiverQuartz");
    expect(line.rest).toBe(" won as Jinx with you, 10/3/9");
    expect(line.championId).toBe(222);
    expect(line.when).toBe("2 hours ago");
    expect(line.to).toMatch(/^\/players\/7\/matches\/NA1_/);
    expect(feedLine(feed(1), NOW_MS).rest).toBe(" lost as Thresh, 1/4/18");
  });

  test("a win streak has a spark in place of a champion", () => {
    const line = feedLine(feed(2), NOW_MS);
    expect(line.lead + line.rest).toBe("Oakheart is on a 6-game win streak");
    expect(line.championId).toBeNull();
    expect(line.to).toBe("/players/9");
  });

  test("a streak cut off by the games read is at least that long", () => {
    const streak = { ...feed(2), games: 20, atLeast: true };
    const line = feedLine(streak, NOW_MS);
    expect(line.rest).toBe(" is on a win streak of at least 20 games");
  });

  test("a pentakill is marked and links to the game", () => {
    const line = feedLine(feed(3), NOW_MS);
    expect(line.rest).toBe(" got a pentakill as Yasuo");
    expect(line.highlight).toBe("Pentakill");
    expect(line.when).toBe("Yesterday");
    expect(line.to).toMatch(/^\/players\/10\/matches\//);
  });

  test("a rank up names the rank, and the queue when it is not Solo/Duo", () => {
    expect(feedLine(feed(4), NOW_MS).rest).toBe(" reached Platinum I");
    const flex: HomeData["feed"][number] = {
      kind: "rankUp",
      playerId: 11,
      alias: "Halcyon",
      guildIds: [RIFT],
      at: NOW_MS - 31 * 3_600_000,
      queue: "flex",
      rank: { tier: "platinum", division: 1, lp: 0, wins: 60, losses: 55 },
    };
    expect(feedLine(flex, NOW_MS).rest).toBe(" reached Platinum I in Flex");
  });

  test("every line of a week has its own key", () => {
    const keys = homeFixture().feed.map((item) => feedLine(item, NOW_MS).key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("youLines", () => {
  const you = homeFixture().you;
  if (you === null) throw new Error("The fixture has a You panel");

  test("reads the form, the streak and both ladders", () => {
    expect(youLines(you)).toEqual({
      lead: "Won 12 of the last 20",
      sub: "On a 3-game win streak.",
      to: "/players/3",
      rank: {
        crest: "Emerald",
        division: "II",
        leaguePoints: 64,
        secondary: "Platinum I, 12 LP in Flex",
      },
    });
  });

  test("says nothing of a streak of one, and names a losing one", () => {
    expect(youLines(streakOf(you, 1, "win")).sub).toBeNull();
    expect(youLines(streakOf(you, 4, "loss")).sub).toBe(
      "On a 4-game losing streak.",
    );
    expect(youLines(streakOf(you, 20, "win", true)).sub).toBe(
      "On a win streak of at least 20 games.",
    );
  });

  test("a single game is not 'of the last 1'", () => {
    expect(youLines(oneGame(you, 1)).lead).toBe("Won the last game");
    expect(youLines(oneGame(you, 0)).lead).toBe("Lost the last game");
  });

  test("with no games there is no form, and with no rank no rank", () => {
    const lines = youLines({
      ...you,
      form: null,
      rank: { solo: null, flex: null },
    });
    expect(lines.lead).toBeNull();
    expect(lines.sub).toBeNull();
    expect(lines.rank).toBeNull();
  });

  test("a Flex-only player leads with Flex, labelled as such", () => {
    const flexOnly = youLines({
      ...you,
      rank: { solo: null, flex: you.rank.flex },
    });
    expect(flexOnly.rank).toMatchObject({
      crest: "Platinum",
      division: "I",
      leaguePoints: 12,
      secondary: "Flex",
    });
  });

  test("an apex rank has no division", () => {
    const master = youLines({
      ...you,
      rank: {
        solo: { tier: "master", division: 1, lp: 212, wins: 1, losses: 1 },
        flex: null,
      },
    });
    expect(master.rank?.division).toBeUndefined();
    expect(master.rank?.crest).toBe("Master");
  });
});

describe("challengeLines", () => {
  const challenge = homeFixture().challenge;
  if (challenge === null) throw new Error("The fixture has a challenge");

  test("counts the steps done and links to the run", () => {
    expect(challengeLines(challenge)).toEqual({
      lead: "1 of 3 done",
      sub: "Win 3 games on a champion you haven't played this act.",
      to: "/challenge-runs/1b4e28ba-2fa1-41d2-883f-0016d3cca427",
      steps: { done: 1, total: 3 },
    });
  });

  test("draws no discs for a challenge counted in the dozens", () => {
    expect(
      challengeLines({ ...challenge, done: 12, total: 50 }).steps,
    ).toBeNull();
  });
});

describe("climberRows", () => {
  test("shows each gain as a plus and links to the person", () => {
    expect(climberRows(homeFixture().climbers)).toEqual([
      {
        playerId: 3,
        name: "Northstar",
        you: true,
        points: "+63",
        to: "/players/3",
      },
      {
        playerId: 11,
        name: "Halcyon",
        you: false,
        points: "+41",
        to: "/players/11",
      },
      {
        playerId: 9,
        name: "Oakheart",
        you: false,
        points: "+38",
        to: "/players/9",
      },
    ]);
  });
});
