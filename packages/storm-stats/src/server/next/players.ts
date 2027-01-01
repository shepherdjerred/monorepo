import {
  parseDirectoryQuery,
  PLAYER_DIRECTORY_API_PATH,
  PLAYER_DIRECTORY_SESSIONS_API_PATH,
  PLAYER_DIRECTORY_SUMMARY_API_PATH,
} from "@shepherdjerred/storm-stats/shared/next/players-directory.ts";
import {
  queryPlayerDirectory,
  queryPlayerDirectorySummary,
  queryRecentSessions,
} from "@shepherdjerred/storm-stats/server/queries/players/directory.ts";
import {
  findSubject,
  queryPageCompare,
  queryPageFighting,
  queryPageGames,
  queryPageHeader,
  queryPageOverview,
  queryPagePerks,
  queryPageProgress,
  queryPageSurvival,
  queryPageTrade,
} from "@shepherdjerred/storm-stats/server/queries/players/profile.ts";
import { queryPageRivals } from "@shepherdjerred/storm-stats/server/queries/players/rivals.ts";
import { queryPlayerHistory } from "@shepherdjerred/storm-stats/server/queries/player-history.ts";
import { withoutPlace } from "@shepherdjerred/storm-stats/server/queries/players/visits.ts";
import { PlayerHistoryFiltersSchema } from "@shepherdjerred/storm-stats/shared/player-history.ts";
import {
  PLAYER_PAGE_SECTIONS,
  VISIT_FILTERS,
  type PlayerPageSection,
  type PlayerPageSessions,
} from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import type { PlayerRow } from "@shepherdjerred/storm-stats/server/schema.ts";
import type { NextRead, NextReadRequest } from "./read.ts";

type ProfileQuery = (
  db: NextReadRequest["db"],
  player: PlayerRow,
  now: Date,
) => object;

/** A read about the player an address names, or "Player not found". */
function profileRead(
  suffix: "" | "/rivals" | `/${PlayerPageSection}`,
  query: ProfileQuery,
): NextRead {
  return {
    path: `/api/v1/player-page/:id${suffix}`,
    read: ({ db, params, viewer, now }) => {
      const player = findSubject(db, params["id"] ?? "", viewer);
      return player === null
        ? { status: 404, error: "Player not found" }
        : { status: 200, body: query(db, player, now) };
    },
  };
}

const PROFILE_QUERIES: Readonly<Record<PlayerPageSection, ProfileQuery>> = {
  overview: queryPageOverview,
  perks: queryPagePerks,
  progress: queryPageProgress,
  survival: queryPageSurvival,
  fighting: queryPageFighting,
  trade: queryPageTrade,
  games: queryPageGames,
  compare: queryPageCompare,
};

/**
 * The current site's session history, without worlds or modes: an old link
 * that filters by one gets every session.
 */
const sessionsRead: NextRead = {
  path: "/api/v1/player-page/:id/sessions",
  read: ({ db, params, query, viewer, now }) => {
    const filters = PlayerHistoryFiltersSchema.safeParse(
      Object.fromEntries(
        VISIT_FILTERS.flatMap((name) => {
          const value = query.get(name);
          return value === null ? [] : [[name, value]];
        }),
      ),
    );
    if (!filters.success)
      return { status: 400, error: "Invalid session filters or date range." };
    const player = findSubject(db, params["id"] ?? "", viewer);
    const history =
      player === null
        ? null
        : queryPlayerHistory(db, player.uuid, filters.data, now.toISOString());
    if (history === null) return { status: 404, error: "Player not found" };
    const body: PlayerPageSessions = {
      ...history,
      sessions: history.sessions.map((session) => withoutPlace(session)),
    };
    return { status: 200, body };
  },
};

export const playersReads: readonly NextRead[] = [
  sessionsRead,
  profileRead("", queryPageHeader),
  ...PLAYER_PAGE_SECTIONS.map((section) =>
    profileRead(`/${section}`, PROFILE_QUERIES[section]),
  ),
  // Never cached: turning the setting off counts on the next read.
  { ...profileRead("/rivals", queryPageRivals), live: true },
  {
    path: PLAYER_DIRECTORY_API_PATH,
    read: ({ db, query, viewer, now }) => ({
      status: 200,
      body: queryPlayerDirectory(db, parseDirectoryQuery(query), viewer, now),
    }),
  },
  {
    path: PLAYER_DIRECTORY_SUMMARY_API_PATH,
    read: ({ db, now }) => ({
      status: 200,
      body: queryPlayerDirectorySummary(db, now),
    }),
  },
  {
    path: PLAYER_DIRECTORY_SESSIONS_API_PATH,
    read: ({ db, now }) => ({
      status: 200,
      body: queryRecentSessions(db, now),
    }),
  },
];
