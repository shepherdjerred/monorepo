import {
  DiscordAccountIdSchema,
  DiscordGuildIdSchema,
  LeaguePuuidSchema,
  type LeaguePuuid,
} from "@scout-for-lol/data";
import { RiotMatchIdSchema } from "@scout-for-lol/domain/identity/brands.ts";
import { describe, expect, test } from "vitest";
import type { RosterGameRow } from "#src/reports/duckdb/consumer/pages/roster-lake-reads.ts";
import {
  buildHomeFeed,
  HOME_FEED_LINES,
} from "#src/trpc/router/consumer/home/home-feed.ts";
import {
  accountCompleteSinceMs,
  resolveHomePeople,
  type HomePerson,
} from "#src/trpc/router/consumer/home/home-people.ts";

const NOW = Date.UTC(2026, 11, 3, 12);
const HOUR = 3_600_000;
const SINCE = NOW - 7 * 24 * HOUR;
const PUUID: LeaguePuuid = LeaguePuuidSchema.parse("p".repeat(78));

function game(
  n: number,
  hoursAgo: number,
  overrides: Partial<RosterGameRow> = {},
): RosterGameRow {
  return {
    puuid: PUUID,
    match_id: RiotMatchIdSchema.parse(`NA1_${(7_000_000 + n).toString()}`),
    game_creation_ms: NOW - hoursAgo * HOUR,
    champion_id: 103,
    champion_name: "Ahri",
    queue: "solo",
    queue_id: 420,
    win: true,
    kills: 4,
    deaths: 2,
    assists: 6,
    largest_multi_kill: 1,
    game_mode: "CLASSIC",
    team_id: 100,
    player_subteam_id: null,
    ...overrides,
  };
}

function person(
  playerId: number,
  alias: string,
  games: RosterGameRow[],
  isYou = false,
): HomePerson {
  // One account whose games are all the ones held, as the lake read keeps them.
  return {
    playerId,
    alias,
    isYou,
    guildIds: [],
    puuids: new Set([PUUID]),
    playerIds: [playerId],
    games,
    completeSinceMs: accountCompleteSinceMs(games, SINCE),
  };
}

function feedOf(people: HomePerson[]) {
  return buildHomeFeed({ people, moves: [], nowMs: NOW });
}

describe("buildHomeFeed: win streaks", () => {
  test("a six-game streak is one streak line and no individual wins", () => {
    const oak = person(
      2,
      "Oakheart",
      [1, 2, 3, 4, 5, 6].map((n) => game(n, n)),
    );
    const feed = feedOf([oak]);
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({
      kind: "streak",
      alias: "Oakheart",
      games: 6,
      atLeast: false,
      // The time of the streak's newest game.
      at: NOW - HOUR,
    });
  });

  test("a streak broken by a loss folds only the wins in front of it", () => {
    const oak = person(2, "Oakheart", [
      ...[1, 2, 3, 4, 5].map((n) => game(n, n)),
      game(6, 6, { win: false }),
      game(7, 7),
      game(8, 8),
    ]);
    const feed = feedOf([oak]);
    expect(feed.map((item) => item.kind)).toEqual([
      "streak",
      "game",
      "game",
      "game",
    ]);
    expect(feed.slice(1)).toMatchObject([
      { win: false },
      { win: true },
      { win: true },
    ]);
  });

  test("a loss in front of the wins means there is no streak to fold", () => {
    const oak = person(2, "Oakheart", [
      game(1, 1, { win: false }),
      ...[2, 3, 4, 5, 6].map((n) => game(n, n)),
    ]);
    expect(feedOf([oak]).map((item) => item.kind)).toEqual(
      Array.from({ length: 6 }, () => "game"),
    );
  });

  test("a streak under five games keeps its win lines", () => {
    const oak = person(
      2,
      "Oakheart",
      [1, 2, 3, 4].map((n) => game(n, n)),
    );
    expect(feedOf([oak]).map((item) => item.kind)).toEqual([
      "game",
      "game",
      "game",
      "game",
    ]);
  });

  test("a streak game played with the viewer stays, as a social line", () => {
    const oak = person(
      2,
      "Oakheart",
      [1, 2, 3, 4, 5, 6].map((n) => game(n, n)),
    );
    // The viewer was in match 3 on Oakheart's side and in match 4 on the other.
    const you = person(
      1,
      "Northstar",
      [game(3, 3), game(4, 4, { team_id: 200 })],
      true,
    );
    const feed = feedOf([you, oak]);
    // Newest first: the streak's newest game is newer than the one with you.
    expect(feed.map((item) => item.kind)).toEqual(["streak", "game"]);
    expect(feed[0]).toMatchObject({ kind: "streak", games: 6, at: NOW - HOUR });
    expect(feed[1]).toMatchObject({
      kind: "game",
      alias: "Oakheart",
      withYou: true,
      at: NOW - 3 * HOUR,
    });
  });

  test("a pentakill inside the streak stays a pentakill line", () => {
    const oak = person(
      2,
      "Oakheart",
      [1, 2, 3, 4, 5, 6].map((n) =>
        game(n, n, n === 4 ? { largest_multi_kill: 5 } : {}),
      ),
    );
    expect(feedOf([oak]).map((item) => item.kind)).toEqual([
      "streak",
      "pentakill",
    ]);
  });

  test("another person's wins are not folded into someone else's streak", () => {
    const oak = person(
      2,
      "Oakheart",
      [1, 2, 3, 4, 5].map((n) => game(n, n)),
    );
    const quillon = person(3, "Quillon", [game(20, 2), game(21, 3)]);
    const feed = feedOf([oak, quillon]);
    expect(feed.filter((item) => item.alias === "Quillon")).toHaveLength(2);
    expect(feed.filter((item) => item.alias === "Oakheart")).toHaveLength(1);
  });

  test("a 25-game streak inside the week folds into one line", () => {
    const wins = Array.from({ length: 25 }, (_, index) =>
      game(index + 1, index + 1),
    );
    const feed = feedOf([person(2, "Oakheart", wins)]);
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({
      kind: "streak",
      games: 25,
      atLeast: true,
      at: NOW - HOUR,
    });
  });

  test("a streak that began before the week folds its in-week wins and reports its whole run", () => {
    // Six wins in the week, then eight older wins from the form window, then a
    // loss: the run is fourteen games and has ended, so it is not "at least".
    const inWeek = [1, 2, 3, 4, 5, 6].map((n) => game(n, n));
    const before = Array.from({ length: 8 }, (_, index) =>
      game(50 + index, 24 * 9 + index),
    );
    const loss = game(99, 24 * 10, { win: false });
    const feed = feedOf([person(2, "Oakheart", [...inWeek, ...before, loss])]);
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({
      kind: "streak",
      games: 14,
      atLeast: false,
      at: NOW - HOUR,
    });
  });

  test("a streak through every game held, with a full form window, is at least that long", () => {
    const inWeek = [1, 2, 3, 4, 5, 6].map((n) => game(n, n));
    const before = Array.from({ length: 14 }, (_, index) =>
      game(50 + index, 24 * 9 + index),
    );
    const feed = feedOf([person(2, "Oakheart", [...inWeek, ...before])]);
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({ kind: "streak", games: 20, atLeast: true });
  });

  test("a win outside the week is never a line of its own", () => {
    const inWeek = [1, 2, 3, 4, 5].map((n) => game(n, n));
    const before = game(50, 24 * 9);
    const loss = game(99, 24 * 10, { win: false });
    const feed = feedOf([person(2, "Oakheart", [...inWeek, before, loss])]);
    expect(feed.map((item) => item.kind)).toEqual(["streak"]);
  });

  test("the cap is applied after folding", () => {
    // The streak's fifteen wins are the newest games. Capping first would
    // spend fifteen of the fifty lines on them; folding first leaves room for
    // forty-nine of Quillon's sixty.
    const streakGames = Array.from({ length: 15 }, (_, index) =>
      game(index + 1, index + 1),
    );
    const others = Array.from({ length: 60 }, (_, index) =>
      game(100 + index, 20 + index, { win: index % 2 === 0 }),
    );
    const oak = person(2, "Oakheart", streakGames);
    const quillon = person(3, "Quillon", others);
    const feed = feedOf([oak, quillon]);
    expect(feed).toHaveLength(HOME_FEED_LINES);
    expect(feed.filter((item) => item.alias === "Oakheart")).toHaveLength(1);
    expect(feed.filter((item) => item.alias === "Quillon")).toHaveLength(
      HOME_FEED_LINES - 1,
    );
    // Newest first still holds.
    expect(feed.map((item) => item.at)).toEqual(
      feed.map((item) => item.at).toSorted((left, right) => right - left),
    );
  });
});

describe("buildHomeFeed: a person with several accounts", () => {
  const PUUID_A = LeaguePuuidSchema.parse("a".repeat(78));
  const PUUID_B = LeaguePuuidSchema.parse("b".repeat(78));
  const viewerDiscordId = DiscordAccountIdSchema.parse("300000000000000051");
  const serverId = DiscordGuildIdSchema.parse("100000000000000001");

  function twoAccounts(games: RosterGameRow[]) {
    const people = resolveHomePeople({
      players: [
        {
          id: 2,
          alias: "Oakheart",
          serverId,
          discordId: null,
          accounts: [{ puuid: PUUID_A }, { puuid: PUUID_B }],
        },
      ],
      games,
      viewerDiscordId,
      sinceMs: SINCE,
    });
    return feedOf(people);
  }

  test("does not count a win across a gap left by an account's truncated history", () => {
    // Account A: 25 wins this week; its loss 8 days ago is not read (the read
    // keeps the week and the newest twenty). Account B: a win 9 days ago, then
    // a loss. Joined naively the run is 26 wins; the real one is 25, ended by
    // the loss from 8 days ago.
    const week = Array.from({ length: 25 }, (_, index) =>
      game(index + 1, index + 1, { puuid: PUUID_A }),
    );
    const bWin = game(60, 24 * 9, { puuid: PUUID_B });
    const bLoss = game(61, 24 * 10, { puuid: PUUID_B, win: false });
    const feed = twoAccounts([...week, bWin, bLoss]);
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({
      kind: "streak",
      games: 25,
      // The real run is 25 and ended; the page only knows it is at least that.
      atLeast: true,
      at: NOW - HOUR,
    });
  });

  test("counts across accounts whose histories are whole", () => {
    // Two accounts under twenty games each hold everything they ever played,
    // so a run that spans both is exact and has ended.
    const a = [1, 2, 3].map((n) => game(n, n * 2, { puuid: PUUID_A }));
    const b = [4, 5, 6].map((n) => game(n, n * 2 - 1, { puuid: PUUID_B }));
    const loss = game(9, 30, { puuid: PUUID_A, win: false });
    const feed = twoAccounts([...a, ...b, loss]);
    expect(feed.filter((item) => item.kind === "streak")).toMatchObject([
      { games: 6, atLeast: false },
    ]);
  });

  test("an account is whole back to its oldest held game, or to the week when that is newer", () => {
    // Twenty games reaching past the week: whole back to the twentieth.
    const deep = Array.from({ length: 20 }, (_, index) =>
      game(index, 24 * 8 + index),
    );
    expect(accountCompleteSinceMs(deep, SINCE)).toBe(
      NOW - (24 * 8 + 19) * HOUR,
    );
    // Twenty games all inside the week: the read kept the whole week.
    const recent = Array.from({ length: 20 }, (_, index) =>
      game(index, 24 + index),
    );
    expect(accountCompleteSinceMs(recent, SINCE)).toBe(SINCE);
    // Under twenty games is the account's whole history.
    expect(accountCompleteSinceMs([game(1, 1)], SINCE)).toBeNull();
  });
});
