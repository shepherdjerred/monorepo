import {
  MinigamesQuerySchema,
  type MinigamesQuery,
} from "@shepherdjerred/storm-stats/shared/minigames.ts";
import { GAMES_API } from "@shepherdjerred/storm-stats/shared/next/games.ts";
import { queryBots } from "@shepherdjerred/storm-stats/server/queries/games/bots.ts";
import { queryKits } from "@shepherdjerred/storm-stats/server/queries/games/kits.ts";
import { queryMaps } from "@shepherdjerred/storm-stats/server/queries/games/maps.ts";
import {
  queryMatchPage,
  queryScoreboard,
} from "@shepherdjerred/storm-stats/server/queries/games/matches.ts";
import { queryGamesOverview } from "@shepherdjerred/storm-stats/server/queries/games/overview.ts";
import { loadScoreLines } from "@shepherdjerred/storm-stats/server/queries/games/people.ts";
import { queryPlayerLookup } from "@shepherdjerred/storm-stats/server/queries/games/player.ts";
import { querySearchAndDestroy } from "@shepherdjerred/storm-stats/server/queries/games/search-and-destroy.ts";
import type { NextRead, NextReadRequest, NextReadResult } from "./read.ts";

/** A read that takes the board's parameters, as old addresses wrote them. */
function withBoardQuery(
  answer: (request: NextReadRequest, query: MinigamesQuery) => object,
): (request: NextReadRequest) => NextReadResult {
  return (request) => {
    const parsed = MinigamesQuerySchema.safeParse(
      Object.fromEntries(request.query),
    );
    return parsed.success
      ? { status: 200, body: answer(request, parsed.data) }
      : { status: 400, error: "Invalid query" };
  };
}

function found(body: object | null, error: string): NextReadResult {
  return body === null ? { status: 404, error } : { status: 200, body };
}

export const gamesReads: readonly NextRead[] = [
  {
    path: GAMES_API.overview,
    read: ({ db }) => ({
      status: 200,
      body: queryGamesOverview(db, loadScoreLines(db)),
    }),
  },
  {
    path: GAMES_API.searchAndDestroy,
    read: withBoardQuery(({ db }, query) =>
      querySearchAndDestroy(db, loadScoreLines(db), query),
    ),
  },
  {
    path: GAMES_API.player,
    read: ({ db, params }) =>
      found(
        queryPlayerLookup(loadScoreLines(db), params["id"] ?? ""),
        "No saved scoreboards for that player",
      ),
  },
  {
    path: GAMES_API.kits,
    read: ({ db }) => ({
      status: 200,
      body: queryKits(db, loadScoreLines(db)),
    }),
  },
  {
    path: GAMES_API.maps,
    read: ({ db }) => ({
      status: 200,
      body: { maps: queryMaps(db, loadScoreLines(db)) },
    }),
  },
  {
    path: GAMES_API.matches,
    read: withBoardQuery(({ db }, query) =>
      queryMatchPage(db, loadScoreLines(db), query.matchPage ?? 1),
    ),
  },
  {
    path: GAMES_API.match,
    read: ({ db, params, now }) =>
      found(
        queryScoreboard(db, params["id"] ?? "", now.toISOString()),
        "That match isn't saved",
      ),
  },
  {
    path: GAMES_API.bots,
    read: ({ db }) => ({ status: 200, body: queryBots(db) }),
  },
];
