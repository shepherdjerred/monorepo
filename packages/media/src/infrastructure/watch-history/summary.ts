import type { Prisma } from "#generated/prisma/client.ts";
import type { Database } from "#infrastructure/database.ts";
import type {
  ViewerWatch,
  WatchKind,
  WatchSummarySource,
} from "#shared/watch-history/contract.ts";

type SummaryClient = Pick<
  Prisma.TransactionClient,
  "userWatchSummary" | "mediaItem"
>;

export type MergeWatchSummaryInput = {
  userId: string;
  kind: WatchKind;
  tmdbId: number;
  title: string;
  year: number | null;
  posterPath: string | null;
  watchCountDelta: number;
  episodesWatchedDelta: number;
  observedWatchCount?: number | undefined;
  observedEpisodesWatched?: number | undefined;
  firstWatchedAt: Date;
  lastWatchedAt: Date;
  source: "plex" | "tautulli";
};

function mergeSource(
  existing: string,
  incoming: "plex" | "tautulli",
): WatchSummarySource {
  if (existing === "mixed") return "mixed";
  if (existing === incoming) return incoming;
  return "mixed";
}

function earlierDate(left: Date, right: Date): Date {
  return left.getTime() <= right.getTime() ? left : right;
}

function laterDate(left: Date, right: Date): Date {
  return left.getTime() >= right.getTime() ? left : right;
}

/**
 * Retention-proof upsert of `UserWatchSummary` per `(userId, kind, tmdbId)`.
 * Never linked by FK to `MediaItem` or `LibraryAsset`, so deleting files from
 * disk never erases what a user watched.
 */
export async function mergeUserWatchSummary(
  tx: Pick<Prisma.TransactionClient, "userWatchSummary">,
  input: MergeWatchSummaryInput,
): Promise<boolean> {
  const existing = await tx.userWatchSummary.findUnique({
    where: {
      userId_kind_tmdbId: {
        userId: input.userId,
        kind: input.kind,
        tmdbId: input.tmdbId,
      },
    },
  });
  if (existing === null) {
    const initialCount = Math.max(
      1,
      input.observedWatchCount ?? input.watchCountDelta,
    );
    const initialEpisodes = Math.max(
      0,
      input.observedEpisodesWatched ?? input.episodesWatchedDelta,
    );
    await tx.userWatchSummary.create({
      data: {
        userId: input.userId,
        kind: input.kind,
        tmdbId: input.tmdbId,
        title: input.title || `TMDB #${String(input.tmdbId)}`,
        year: input.year,
        posterPath: input.posterPath,
        watchCount: initialCount,
        episodesWatched: initialEpisodes,
        firstWatchedAt: input.firstWatchedAt,
        lastWatchedAt: input.lastWatchedAt,
        source: input.source,
      },
    });
    return true;
  }

  const nextCount = Math.max(
    existing.watchCount + Math.max(0, input.watchCountDelta),
    input.observedWatchCount ?? 0,
    1,
  );
  const nextEpisodes = Math.max(
    existing.episodesWatched + Math.max(0, input.episodesWatchedDelta),
    input.observedEpisodesWatched ?? 0,
    0,
  );
  const nextFirst = earlierDate(existing.firstWatchedAt, input.firstWatchedAt);
  const nextLast = laterDate(existing.lastWatchedAt, input.lastWatchedAt);
  const nextSource = mergeSource(existing.source, input.source);
  const nextTitle =
    input.title !== "" &&
    (existing.title === "" || existing.title.startsWith("TMDB #"))
      ? input.title
      : existing.title;
  const nextYear = existing.year ?? input.year;
  const nextPoster = existing.posterPath ?? input.posterPath;

  await tx.userWatchSummary.update({
    where: { id: existing.id },
    data: {
      title: nextTitle,
      year: nextYear,
      posterPath: nextPoster,
      watchCount: nextCount,
      episodesWatched: nextEpisodes,
      firstWatchedAt: nextFirst,
      lastWatchedAt: nextLast,
      source: nextSource,
    },
  });
  return true;
}

/**
 * Record a live watch completion from Plex webhook / WatchState or
 * PlaybackCollector into `UserWatchSummary`. Resolves seasons/episodes up to
 * their root series so summaries are always keyed by `(userId, movie|series, tmdbId)`.
 */
export async function recordLiveWatchSummary(
  tx: SummaryClient,
  input: {
    userId: string;
    mediaId: string;
    watchedAt: Date;
    watchCountDelta?: number | undefined;
    newEpisodeCompletion?: boolean | undefined;
    source?: "plex" | "tautulli" | undefined;
  },
): Promise<boolean> {
  const item = await tx.mediaItem.findUnique({
    where: { id: input.mediaId },
    select: {
      kind: true,
      tmdbId: true,
      title: true,
      year: true,
      posterPath: true,
      parent: {
        select: {
          kind: true,
          tmdbId: true,
          title: true,
          year: true,
          posterPath: true,
          parent: {
            select: {
              kind: true,
              tmdbId: true,
              title: true,
              year: true,
              posterPath: true,
            },
          },
        },
      },
    },
  });
  if (item === null) return false;
  const root = item.parent?.parent ?? item.parent ?? item;
  if ((root.kind !== "movie" && root.kind !== "series") || root.tmdbId === null)
    return false;
  const isEpisode = item.kind === "episode";
  const countDelta = Math.max(1, input.watchCountDelta ?? 1);
  const episodesDelta =
    isEpisode && input.newEpisodeCompletion !== false ? 1 : 0;
  return mergeUserWatchSummary(tx, {
    userId: input.userId,
    kind: root.kind,
    tmdbId: root.tmdbId,
    title: root.title,
    year: root.year,
    posterPath: root.posterPath,
    watchCountDelta: countDelta,
    episodesWatchedDelta: episodesDelta,
    firstWatchedAt: input.watchedAt,
    lastWatchedAt: input.watchedAt,
    source: input.source ?? "plex",
  });
}

export function viewerWatchKey(kind: WatchKind, tmdbId: number): string {
  return `${kind}:${String(tmdbId)}`;
}

function toViewerWatch(row: {
  watchCount: number;
  episodesWatched: number;
  firstWatchedAt: Date;
  lastWatchedAt: Date;
}): ViewerWatch {
  return {
    watched: true,
    watchCount: row.watchCount,
    episodesWatched: row.episodesWatched,
    firstWatchedAt: row.firstWatchedAt.toISOString(),
    lastWatchedAt: row.lastWatchedAt.toISOString(),
  };
}

/** Batch-loads `ViewerWatch` badges for Discover and Search cards in one query. */
export async function readViewerWatchMap(
  db: Pick<Database, "userWatchSummary">,
  userId: string,
  titles: readonly { kind: WatchKind; externalId: number }[],
): Promise<Map<string, ViewerWatch>> {
  const map = new Map<string, ViewerWatch>();
  if (titles.length === 0) return map;
  const movieIds = [
    ...new Set(
      titles.filter((t) => t.kind === "movie").map((t) => t.externalId),
    ),
  ];
  const seriesIds = [
    ...new Set(
      titles.filter((t) => t.kind === "series").map((t) => t.externalId),
    ),
  ];
  const filters: Prisma.UserWatchSummaryWhereInput[] = [];
  if (movieIds.length > 0)
    filters.push({ kind: "movie", tmdbId: { in: movieIds } });
  if (seriesIds.length > 0)
    filters.push({ kind: "series", tmdbId: { in: seriesIds } });
  if (filters.length === 0) return map;
  const rows = await db.userWatchSummary.findMany({
    where: { userId, OR: filters },
    select: {
      kind: true,
      tmdbId: true,
      watchCount: true,
      episodesWatched: true,
      firstWatchedAt: true,
      lastWatchedAt: true,
    },
  });
  for (const row of rows) {
    if (row.kind !== "movie" && row.kind !== "series") continue;
    map.set(viewerWatchKey(row.kind, row.tmdbId), toViewerWatch(row));
  }
  return map;
}

/** Reads `ViewerWatch` for one movie or series (used by Catalog & Media detail). */
export async function readViewerWatchForTitle(
  db: Pick<Prisma.TransactionClient, "userWatchSummary">,
  userId: string,
  kind: WatchKind,
  tmdbId: number,
): Promise<ViewerWatch | null> {
  const row = await db.userWatchSummary.findUnique({
    where: { userId_kind_tmdbId: { userId, kind, tmdbId } },
    select: {
      watchCount: true,
      episodesWatched: true,
      firstWatchedAt: true,
      lastWatchedAt: true,
    },
  });
  return row === null ? null : toViewerWatch(row);
}
