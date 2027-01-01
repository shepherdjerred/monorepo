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
import {
  PLAYER_PAGE_SECTIONS,
  type PlayerPageSection,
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
  suffix: "" | `/${PlayerPageSection}`,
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

export const playersReads: readonly NextRead[] = [
  profileRead("", queryPageHeader),
  ...PLAYER_PAGE_SECTIONS.map((section) =>
    profileRead(`/${section}`, PROFILE_QUERIES[section]),
  ),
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
