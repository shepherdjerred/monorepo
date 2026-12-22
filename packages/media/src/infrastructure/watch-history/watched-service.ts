import type { MediaActor } from "#application/auth.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import type { Database } from "#infrastructure/database.ts";
import {
  WatchedCatalogResponseSchema,
  type WatchedCatalogItem,
  type WatchedCatalogQuery,
  type WatchedCatalogResponse,
  type WatchSummarySource,
} from "#shared/watch-history/contract.ts";
import { filterAndSortWatchedItems } from "#shared/watch-history/query.ts";

function normalizeSource(source: string): WatchSummarySource {
  if (source === "tautulli" || source === "mixed") return source;
  return "plex";
}

type MediaPresence = {
  mediaId: string;
  onDisk: boolean;
  posterPath: string | null;
};

async function readOnDiskPresence(
  db: Database,
  summaries: readonly { kind: string; tmdbId: number }[],
): Promise<Map<string, MediaPresence>> {
  const movieIds = [
    ...new Set(
      summaries.filter((row) => row.kind === "movie").map((row) => row.tmdbId),
    ),
  ];
  const seriesIds = [
    ...new Set(
      summaries.filter((row) => row.kind === "series").map((row) => row.tmdbId),
    ),
  ];
  const filters: Prisma.MediaItemWhereInput[] = [];
  if (movieIds.length > 0)
    filters.push({ kind: "movie", tmdbId: { in: movieIds } });
  if (seriesIds.length > 0)
    filters.push({ kind: "series", tmdbId: { in: seriesIds } });
  const presence = new Map<string, MediaPresence>();
  if (filters.length === 0) return presence;

  const mediaRows = await db.mediaItem.findMany({
    where: { OR: filters },
    select: {
      id: true,
      kind: true,
      tmdbId: true,
      availability: true,
      posterPath: true,
      assets: {
        where: { current: true, asset: { owned: true } },
        take: 1,
        select: { assetId: true },
      },
      children: {
        select: {
          children: {
            where: {
              OR: [
                { availability: "available" },
                { assets: { some: { current: true, asset: { owned: true } } } },
              ],
            },
            take: 1,
            select: { id: true },
          },
        },
      },
    },
  });

  for (const row of mediaRows) {
    if (row.tmdbId === null || (row.kind !== "movie" && row.kind !== "series"))
      continue;
    const hasOwnedAsset =
      row.kind === "movie"
        ? row.assets.length > 0
        : row.children.some((season) => season.children.length > 0);
    const onDisk = row.availability === "available" || hasOwnedAsset;
    const key = `${row.kind}:${String(row.tmdbId)}`;
    const existing = presence.get(key);
    if (existing === undefined || (onDisk && !existing.onDisk)) {
      presence.set(key, {
        mediaId: row.id,
        onDisk,
        posterPath: row.posterPath,
      });
    }
  }
  return presence;
}

/**
 * Lists the authenticated user's retention-proof `UserWatchSummary` catalog,
 * LEFT-JOINed with current `MediaItem` + owned `LibraryAsset` to distinguish
 * titles still on disk from off-disk titles.
 */
export async function listWatchedCatalog(
  db: Database,
  actor: MediaActor,
  query: WatchedCatalogQuery,
): Promise<WatchedCatalogResponse> {
  const summaries = await db.userWatchSummary.findMany({
    where: { userId: actor.id },
    orderBy: [{ lastWatchedAt: "desc" }, { title: "asc" }],
  });

  let totalMovies = 0;
  let totalSeries = 0;
  let totalPlays = 0;
  let earliestMs: number | null = null;
  for (const row of summaries) {
    if (row.kind === "movie") totalMovies += 1;
    else if (row.kind === "series") totalSeries += 1;
    totalPlays += row.watchCount;
    const ms = row.firstWatchedAt.getTime();
    if (earliestMs === null || ms < earliestMs) earliestMs = ms;
  }

  const presence = await readOnDiskPresence(db, summaries);

  const enriched: WatchedCatalogItem[] = summaries
    .filter((row) => row.kind === "movie" || row.kind === "series")
    .map((row) => {
      const kind = row.kind === "series" ? "series" : "movie";
      const match = presence.get(`${kind}:${String(row.tmdbId)}`);
      const onDisk = match?.onDisk === true;
      return {
        kind,
        tmdbId: row.tmdbId,
        title: row.title,
        year: row.year,
        posterPath: row.posterPath ?? match?.posterPath ?? null,
        watchCount: row.watchCount,
        episodesWatched: row.episodesWatched,
        firstWatchedAt: row.firstWatchedAt.toISOString(),
        lastWatchedAt: row.lastWatchedAt.toISOString(),
        source: normalizeSource(row.source),
        onDisk,
        mediaId: match?.onDisk === true ? match.mediaId : null,
      };
    });

  const filtered = filterAndSortWatchedItems(enriched, query);

  const page = filtered.slice(query.offset, query.offset + query.limit);
  return WatchedCatalogResponseSchema.parse({
    items: page,
    totalCount: filtered.length,
    hasMore: query.offset + page.length < filtered.length,
    stats: {
      totalMovies,
      totalSeries,
      totalPlays,
      earliestWatchedAt:
        earliestMs === null ? null : new Date(earliestMs).toISOString(),
    },
  });
}
