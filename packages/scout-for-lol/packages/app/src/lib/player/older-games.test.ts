import type { RiotMatchId } from "@scout-for-lol/data";
import { describe, expect, test } from "vitest";
import {
  allEntries,
  nextCursor,
  noOlderGames,
  olderGamesFor,
  olderGamesReducer,
  type HistoryPage,
  type OlderGames,
} from "#src/lib/player/older-games.ts";
import { olderGamesInput } from "#src/lib/player/player-feed.ts";
import {
  FEED_LIMIT,
  playerHistoryInput,
} from "#src/lib/player/player-history-input.ts";
import {
  historyEntry,
  matchId,
  PLAYER_ID,
} from "#src/lib/player/player-fixtures.ts";

const FEED = "feed";

/** `matchHistory` over `total` games, newest first, paged by its own cursor. */
function backend(total: number) {
  const games = Array.from({ length: total }, (_, index) =>
    historyEntry({
      matchId: matchId(index),
      gameCreationMs: 1_000_000 - index,
    }),
  );
  return (input: {
    limit: number;
    cursor?: {
      gameCreationMs: number;
      matchId: RiotMatchId;
      consumed?: number;
    };
  }): HistoryPage => {
    const start =
      input.cursor === undefined
        ? 0
        : games.findIndex((game) => game.matchId === input.cursor?.matchId) + 1;
    const entries = games.slice(start, start + input.limit);
    const last = entries.at(-1);
    const more = start + input.limit < games.length;
    return {
      entries,
      nextCursor:
        last === undefined || !more
          ? null
          : {
              gameCreationMs: last.gameCreationMs,
              matchId: last.matchId,
              consumed: start + entries.length,
            },
    };
  };
}

/** The page's "Show more", pressed until it is gone. */
function readEverything(total: number): {
  entries: readonly { matchId: RiotMatchId }[];
  presses: number;
} {
  const read = backend(total);
  const filters = { games: "all" } as const;
  const first = read(playerHistoryInput(PLAYER_ID, filters));
  let older: OlderGames = noOlderGames(FEED);
  let presses = 0;
  for (
    let cursor = nextCursor(first, older);
    cursor !== undefined;
    cursor = nextCursor(first, older)
  ) {
    older = olderGamesReducer(older, { type: "request", feed: FEED });
    older = olderGamesReducer(older, {
      type: "loaded",
      feed: FEED,
      page: read(olderGamesInput(PLAYER_ID, filters, cursor)),
    });
    presses += 1;
  }
  return { entries: allEntries(first, older), presses };
}

describe("older games", () => {
  test("a player with more than 20 games can reach every game, once", () => {
    const { entries, presses } = readEverything(75);
    expect(entries).toHaveLength(75);
    expect(new Set(entries.map((entry) => entry.matchId)).size).toBe(75);
    expect(entries.map((entry) => entry.matchId)).toEqual(
      Array.from({ length: 75 }, (_, index) => matchId(index)),
    );
    expect(presses).toBe(Math.ceil(75 / FEED_LIMIT) - 1);
  });

  test("a player with 20 games or fewer has nothing behind the first page", () => {
    expect(readEverything(20).presses).toBe(0);
    expect(readEverything(3).entries).toHaveLength(3);
  });

  test("asks for the next page under the same filters, behind the cursor", () => {
    const cursor = { gameCreationMs: 5, matchId: matchId(19), consumed: 20 };
    expect(
      olderGamesInput(PLAYER_ID, { games: 50, queues: ["solo"] }, cursor),
    ).toEqual({
      playerId: PLAYER_ID,
      limit: FEED_LIMIT,
      games: 50,
      queues: ["solo"],
      cursor,
    });
  });
});

describe("olderGamesReducer", () => {
  const page: HistoryPage = { entries: [historyEntry()], nextCursor: null };

  test("loading, then the page, then idle again", () => {
    const loading = olderGamesReducer(noOlderGames(FEED), {
      type: "request",
      feed: FEED,
    });
    expect(loading.status).toBe("loading");
    const loaded = olderGamesReducer(loading, {
      type: "loaded",
      feed: FEED,
      page,
    });
    expect(loaded).toEqual({ feed: FEED, pages: [page], status: "idle" });
  });

  test("a failure keeps the pages already read and allows another try", () => {
    const loaded = olderGamesReducer(noOlderGames(FEED), {
      type: "loaded",
      feed: FEED,
      page,
    });
    const failed = olderGamesReducer(loaded, { type: "failed", feed: FEED });
    expect(failed).toEqual({ feed: FEED, pages: [page], status: "failed" });
    expect(
      olderGamesReducer(failed, { type: "request", feed: FEED }).status,
    ).toBe("loading");
  });

  test("a page that arrives after the filters changed is dropped", () => {
    const next = olderGamesReducer(noOlderGames("other"), {
      type: "loaded",
      feed: FEED,
      page,
    });
    expect(next).toEqual(noOlderGames("other"));
  });

  test("another feed starts from none, whatever was read before", () => {
    const loaded = olderGamesReducer(noOlderGames(FEED), {
      type: "loaded",
      feed: FEED,
      page,
    });
    expect(olderGamesFor(loaded, "other")).toEqual(noOlderGames("other"));
    expect(olderGamesFor(loaded, FEED)).toBe(loaded);
  });
});
