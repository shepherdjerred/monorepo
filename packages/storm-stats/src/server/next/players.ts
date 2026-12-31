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
import type { NextRead } from "./read.ts";

export const playersReads: readonly NextRead[] = [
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
