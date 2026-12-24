import type { MediaActor } from "#application/auth.ts";
import { requireOwner } from "#application/errors.ts";
import type { Database } from "#infrastructure/database.ts";
import type { PlaybackHistoryApplication } from "#application/playback-ports.ts";
import type { TmdbClient } from "#integrations/tmdb.ts";
import type { WatchHistoryRoutesService } from "#server/household/watch-history.ts";
import type {
  WatchHistoryEntry,
  WatchHistoryImportRequest,
} from "#shared/watch-history/contract.ts";
import { activatePlaybackCollector } from "./live-sync.ts";
import {
  createPlexGuidResolver,
  type PlexGuidResolver,
  type PlexTokenProvider,
} from "./guid-resolver.ts";
import {
  importWatchHistory,
  parsePlexSettingsRows,
  parseTautulliHistoryRows,
} from "./importer.ts";
import { readHistoryAggregateStats } from "./history-stats.ts";
import { listWatchedCatalog } from "./watched-service.ts";

function entriesFromRequest(
  input: WatchHistoryImportRequest,
  defaultServerMachineId: string,
): WatchHistoryEntry[] {
  const serverMachineId = input.serverMachineId ?? defaultServerMachineId;
  if (input.format === "plex_settings") {
    return parsePlexSettingsRows(input.rows, { serverMachineId });
  }
  if (input.format === "tautulli") {
    return parseTautulliHistoryRows(input.rows, { serverMachineId });
  }
  return input.entries;
}

export function createWatchHistoryService(deps: {
  db: Database;
  serverMachineId: string;
  playback: Pick<PlaybackHistoryApplication, "timeline">;
  tmdb?: Pick<TmdbClient, "movie" | "series"> | undefined;
  resolveGuid?: PlexGuidResolver | undefined;
  plexToken?: PlexTokenProvider;
  fetcher?: typeof fetch | undefined;
}): WatchHistoryRoutesService {
  const resolveGuid =
    deps.resolveGuid ??
    createPlexGuidResolver(deps.db, {
      plexToken: deps.plexToken,
      fetcher: deps.fetcher,
      fetchTmdbPoster:
        deps.tmdb === undefined
          ? undefined
          : async (kind, tmdbId) => {
              const tmdb = deps.tmdb;
              if (tmdb === undefined) return null;
              if (kind === "movie") {
                const movie = await tmdb.movie(tmdbId);
                return movie.poster_path;
              }
              const series = await tmdb.series(tmdbId);
              return series.poster_path;
            },
    });

  return {
    listWatched: (actor, query) => listWatchedCatalog(deps.db, actor, query),

    importHistory: async (actor: MediaActor, input) => {
      requireOwner(actor);
      const entries = entriesFromRequest(input, deps.serverMachineId);
      return importWatchHistory(deps.db, {
        entries,
        resolveGuid,
        serverMachineId: input.serverMachineId ?? deps.serverMachineId,
      });
    },

    history: async (actor, query) => {
      const { cursor: _cursor, view: _view, ...statsQuery } = query;
      const [timeline, stats] = await Promise.all([
        deps.playback.timeline(actor, query),
        readHistoryAggregateStats(
          deps.db,
          actor,
          deps.serverMachineId,
          statsQuery,
        ),
      ]);
      return { ...timeline, stats };
    },

    activateCollector: async (actor: MediaActor) => {
      requireOwner(actor);
      return activatePlaybackCollector(deps.db, deps.serverMachineId);
    },
  };
}
