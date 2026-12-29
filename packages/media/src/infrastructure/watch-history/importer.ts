import type { Database } from "#infrastructure/database.ts";
import {
  WatchHistoryImportResultSchema,
  type WatchHistoryEntry,
  type WatchHistoryImportResult,
  type WatchKind,
} from "#shared/watch-history/contract.ts";
import type { PlexGuidResolver, ResolvedPlexGuid } from "./guid-resolver.ts";
import {
  loadUserLookup,
  matchEntryUser,
  upsertHistoricalViewRow,
  type PreparedEntry,
} from "./importer-helpers.ts";
import {
  parsePlexSettingsRows as parsePlexRows,
  parseTautulliHistoryRows as parseTautulliRows,
} from "./parsers.ts";
import { mergeUserWatchSummary } from "./summary.ts";
import { invalidatePlaybackStatisticsCache } from "./history-stats.ts";

export function parsePlexSettingsRows(
  rows: Parameters<typeof parsePlexRows>[0],
  options?: Parameters<typeof parsePlexRows>[1],
): WatchHistoryEntry[] {
  return parsePlexRows(rows, options);
}

export function parseTautulliHistoryRows(
  rows: Parameters<typeof parseTautulliRows>[0],
  options?: Parameters<typeof parseTautulliRows>[1],
): WatchHistoryEntry[] {
  return parseTautulliRows(rows, options);
}

async function resolveEntryIdentity(
  entry: WatchHistoryEntry,
  resolveGuid: PlexGuidResolver,
): Promise<ResolvedPlexGuid | null> {
  const targetKind: WatchKind = entry.kind === "movie" ? "movie" : "series";
  const primaryTitle =
    entry.kind === "episode" ? (entry.seriesTitle ?? entry.title) : entry.title;
  const primaryGuid =
    entry.kind === "episode" ? (entry.seriesGuid ?? entry.guid) : entry.guid;

  if (entry.tmdbId !== undefined && entry.tmdbId !== null) {
    return {
      plexGuid: primaryGuid ?? `tmdb://${targetKind}/${String(entry.tmdbId)}`,
      kind: targetKind,
      tmdbId: entry.tmdbId,
      title: primaryTitle,
      year: entry.year,
      posterPath: entry.posterPath,
    };
  }
  if (primaryGuid === null || primaryGuid === "") return null;
  return resolveGuid(primaryGuid, {
    kind: entry.kind,
    title: primaryTitle,
    year: entry.year,
    posterPath: entry.posterPath,
  });
}

type SummaryAccumulator = {
  userId: string;
  kind: WatchKind;
  tmdbId: number;
  title: string;
  year: number | null;
  posterPath: string | null;
  watchCountDelta: number;
  episodesWatchedDelta: number;
  firstWatchedAt: Date;
  lastWatchedAt: Date;
  source: "plex" | "tautulli";
  hasPlex: boolean;
  hasTautulli: boolean;
};

function resolvedTitleFor(item: PreparedEntry): string {
  if (item.resolved !== null && item.resolved.title !== "") {
    return item.resolved.title;
  }
  return item.entry.kind === "episode"
    ? (item.entry.seriesTitle ?? item.entry.title)
    : item.entry.title;
}

function updateAccumulator(
  existing: SummaryAccumulator,
  item: PreparedEntry,
  deltas: { watchCountDelta: number; episodesWatchedDelta: number },
) {
  const watchedAt = new Date(item.entry.viewedAt);
  const title = resolvedTitleFor(item);
  existing.watchCountDelta += deltas.watchCountDelta;
  existing.episodesWatchedDelta += deltas.episodesWatchedDelta;
  if (watchedAt < existing.firstWatchedAt) existing.firstWatchedAt = watchedAt;
  if (watchedAt > existing.lastWatchedAt) existing.lastWatchedAt = watchedAt;
  if (title !== "" && existing.title === "") existing.title = title;
  existing.year ??= item.resolved?.year ?? item.entry.year;
  existing.posterPath ??= item.resolved?.posterPath ?? item.entry.posterPath;
  if (item.entry.source === "plex") existing.hasPlex = true;
  if (item.entry.source === "tautulli") existing.hasTautulli = true;
}

function accumulateSummary(
  map: Map<string, SummaryAccumulator>,
  item: PreparedEntry,
  deltas: { watchCountDelta: number; episodesWatchedDelta: number },
) {
  if (item.resolved === null) return;
  const key = `${item.user.userId}:${item.resolved.kind}:${String(item.resolved.tmdbId)}`;
  const existing = map.get(key);
  if (existing !== undefined) {
    updateAccumulator(existing, item, deltas);
    return;
  }
  const watchedAt = new Date(item.entry.viewedAt);
  map.set(key, {
    userId: item.user.userId,
    kind: item.resolved.kind,
    tmdbId: item.resolved.tmdbId,
    title: resolvedTitleFor(item),
    year: item.resolved.year ?? item.entry.year,
    posterPath: item.resolved.posterPath ?? item.entry.posterPath,
    watchCountDelta: deltas.watchCountDelta,
    episodesWatchedDelta: deltas.episodesWatchedDelta,
    firstWatchedAt: watchedAt,
    lastWatchedAt: watchedAt,
    source: item.entry.source,
    hasPlex: item.entry.source === "plex",
    hasTautulli: item.entry.source === "tautulli",
  });
}

/**
 * Incrementally imports Plex and/or Tautulli watch-history records:
 * 1. Maps Plex/Tautulli accounts -> MediaUser (skipping unmapped accounts cleanly).
 * 2. Resolves GUIDs to TMDB IDs and caches them in `PlexGuidIdentity`.
 * 3. Incrementally upserts `PlexHistoricalView` (never throws `409 history_changed`).
 * 4. Materializes retention-proof `UserWatchSummary` per `(userId, kind, tmdbId)`.
 */
export async function importWatchHistory(
  db: Database,
  input: {
    entries: readonly WatchHistoryEntry[];
    resolveGuid: PlexGuidResolver;
    serverMachineId?: string | undefined;
  },
): Promise<WatchHistoryImportResult> {
  const defaultServer = input.serverMachineId ?? "default";
  const lookup = await loadUserLookup(db, input.serverMachineId);
  let skippedUnmapped = 0;
  let resolvedGuids = 0;
  let unresolvedGuids = 0;
  const prepared: PreparedEntry[] = [];

  for (const entry of input.entries) {
    const user = matchEntryUser(entry, lookup);
    if (user === null) {
      skippedUnmapped += 1;
      continue;
    }
    const resolved = await resolveEntryIdentity(entry, input.resolveGuid);
    if (resolved === null) {
      unresolvedGuids += 1;
    } else {
      resolvedGuids += 1;
    }
    prepared.push({
      entry,
      user,
      serverMachineId: entry.serverMachineId ?? defaultServer,
      resolved,
    });
  }

  let imported = 0;
  let summariesUpdated = 0;

  await db.$transaction(
    async (tx) => {
      const summaries = new Map<string, SummaryAccumulator>();
      for (const item of prepared) {
        if (
          item.resolved !== null &&
          item.entry.guid !== null &&
          item.entry.guid !== "" &&
          item.entry.guid !== item.resolved.plexGuid
        ) {
          await tx.plexGuidIdentity.upsert({
            where: { plexGuid: item.entry.guid },
            create: {
              plexGuid: item.entry.guid,
              kind: item.resolved.kind,
              tmdbId: item.resolved.tmdbId,
              title: item.resolved.title,
              year: item.resolved.year,
              posterPath: item.resolved.posterPath,
            },
            update: {},
          });
        }
        const delta = await upsertHistoricalViewRow(tx, item);
        if (delta.inserted) imported += 1;
        accumulateSummary(summaries, item, delta);
      }

      for (const summary of summaries.values()) {
        await mergeUserWatchSummary(tx, {
          userId: summary.userId,
          kind: summary.kind,
          tmdbId: summary.tmdbId,
          title: summary.title,
          year: summary.year,
          posterPath: summary.posterPath,
          watchCountDelta: summary.watchCountDelta,
          episodesWatchedDelta: summary.episodesWatchedDelta,
          firstWatchedAt: summary.firstWatchedAt,
          lastWatchedAt: summary.lastWatchedAt,
          source: summary.source,
        });
        if (summary.hasPlex && summary.hasTautulli) {
          await tx.userWatchSummary.update({
            where: {
              userId_kind_tmdbId: {
                userId: summary.userId,
                kind: summary.kind,
                tmdbId: summary.tmdbId,
              },
            },
            data: { source: "mixed" },
          });
        }
        summariesUpdated += 1;
      }
    },
    { timeout: 60_000 },
  );

  if (imported > 0 || summariesUpdated > 0) invalidatePlaybackStatisticsCache();

  return WatchHistoryImportResultSchema.parse({
    imported,
    skippedUnmapped,
    resolvedGuids,
    unresolvedGuids,
    summariesUpdated,
  });
}
