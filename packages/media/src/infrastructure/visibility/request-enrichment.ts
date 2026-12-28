import type { Prisma } from "#generated/prisma/client.ts";

export type RequestAiring = {
  state: "upcoming" | "monitoring";
  nextAirDate: string | null;
};

type EnrichmentRequest = {
  id: string;
  mediaId: string;
  newEpisodesFrom: Date | null;
  media: {
    id: string;
    kind: "movie" | "series" | "season" | "episode";
    availability: string;
    year: number | null;
    airDate: Date | null;
    parentId: string | null;
  };
};

type EpisodeAiringRow = { availability: string; airDate: Date | null };

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function airingForMovie(
  req: EnrichmentRequest,
  earliestRelease: string | undefined,
  todayIso: string,
  currentYear: number,
): RequestAiring | undefined {
  if (earliestRelease !== undefined && earliestRelease > todayIso) {
    return { state: "upcoming", nextAirDate: earliestRelease };
  }
  if (
    earliestRelease === undefined &&
    req.media.year !== null &&
    req.media.year > currentYear
  ) {
    return { state: "upcoming", nextAirDate: null };
  }
  return undefined;
}

function airingForEpisode(
  req: EnrichmentRequest,
  now: Date,
): RequestAiring | undefined {
  if (req.media.airDate === null || req.media.airDate > now) {
    return {
      state: "upcoming",
      nextAirDate:
        req.media.airDate === null ? null : isoDate(req.media.airDate),
    };
  }
  return undefined;
}

function airingForCollection(
  req: EnrichmentRequest,
  children: readonly EpisodeAiringRow[],
  now: Date,
): RequestAiring | undefined {
  const futureDates = children
    .flatMap((ep) =>
      ep.airDate !== null && ep.airDate > now ? [ep.airDate] : [],
    )
    .toSorted((a, b) => a.getTime() - b.getTime());
  const nextAirDate =
    futureDates[0] === undefined ? null : isoDate(futureDates[0]);
  const hasAiredMissing = children.some(
    (ep) =>
      ep.availability === "wanted" &&
      ep.airDate !== null &&
      ep.airDate <= now &&
      (req.newEpisodesFrom === null || ep.airDate >= req.newEpisodesFrom),
  );
  if (hasAiredMissing) return undefined;
  const isOnlyNewSeries =
    req.newEpisodesFrom !== null && req.media.kind === "series";
  if (isOnlyNewSeries) return { state: "monitoring", nextAirDate };
  if (children.length === 0) return undefined;
  return {
    state: req.media.kind === "series" ? "monitoring" : "upcoming",
    nextAirDate,
  };
}

/**
 * Sums published default-edition LibraryAsset byte sizes on disk per root
 * media ID (movie or series) in one batched query.
 */
export async function readRequestDiskSizes(
  tx: Prisma.TransactionClient,
  rootMediaIds: readonly string[],
): Promise<Map<string, number>> {
  const uniqueRoots = [...new Set(rootMediaIds)];
  const totals = new Map<string, number>();
  if (uniqueRoots.length === 0) return totals;

  const coverages = await tx.assetCoverage.findMany({
    where: {
      current: true,
      edition: "default",
      asset: { state: "published" },
      OR: [
        { mediaId: { in: uniqueRoots } },
        { media: { parentId: { in: uniqueRoots } } },
        { media: { parent: { parentId: { in: uniqueRoots } } } },
      ],
    },
    select: {
      assetId: true,
      asset: { select: { sizeBytes: true } },
      media: {
        select: {
          id: true,
          parentId: true,
          parent: { select: { parentId: true } },
        },
      },
    },
  });

  const seenAssetsByRoot = new Map<string, Set<string>>();
  for (const row of coverages) {
    const rootId =
      row.media.parent?.parentId ?? row.media.parentId ?? row.media.id;
    let seen = seenAssetsByRoot.get(rootId);
    if (seen === undefined) {
      seen = new Set();
      seenAssetsByRoot.set(rootId, seen);
    }
    if (seen.has(row.assetId)) continue;
    seen.add(row.assetId);
    totals.set(rootId, (totals.get(rootId) ?? 0) + Number(row.asset.sizeBytes));
  }
  return totals;
}

function groupByKey<T>(
  items: readonly T[],
  keyOf: (item: T) => string | null,
): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key === null) continue;
    const list = map.get(key) ?? [];
    list.push(item);
    map.set(key, list);
  }
  return map;
}

async function loadAiringLookups(
  tx: Prisma.TransactionClient,
  wanted: readonly EnrichmentRequest[],
) {
  const movieIds = wanted
    .filter((r) => r.media.kind === "movie")
    .map((r) => r.mediaId);
  const seriesIds = wanted
    .filter((r) => r.media.kind === "series")
    .map((r) => r.mediaId);
  const seasonIds = wanted
    .filter((r) => r.media.kind === "season")
    .map((r) => r.mediaId);

  const [movieDates, seriesEpisodes, seasonEpisodes] = await Promise.all([
    movieIds.length === 0
      ? []
      : tx.mediaReleaseDate.findMany({
          where: { mediaId: { in: movieIds }, date: { not: null } },
          select: { mediaId: true, date: true },
        }),
    seriesIds.length === 0
      ? []
      : tx.mediaItem.findMany({
          where: {
            kind: "episode",
            OR: [
              { parentId: { in: seriesIds } },
              { parent: { parentId: { in: seriesIds } } },
            ],
          },
          select: {
            availability: true,
            airDate: true,
            parentId: true,
            parent: { select: { parentId: true } },
          },
        }),
    seasonIds.length === 0
      ? []
      : tx.mediaItem.findMany({
          where: { kind: "episode", parentId: { in: seasonIds } },
          select: { availability: true, airDate: true, parentId: true },
        }),
  ]);

  const earliestMovieDate = new Map<string, string>();
  for (const row of movieDates) {
    if (row.date === null) continue;
    const prev = earliestMovieDate.get(row.mediaId);
    if (prev === undefined || row.date < prev)
      earliestMovieDate.set(row.mediaId, row.date);
  }
  return {
    earliestMovieDate,
    episodesBySeries: groupByKey(
      seriesEpisodes,
      (ep) => ep.parent?.parentId ?? ep.parentId,
    ),
    episodesBySeason: groupByKey(seasonEpisodes, (ep) => ep.parentId),
  };
}

/**
 * Identifies `wanted` requests that have not aired or released yet so the UI
 * shows "Upcoming" / "Waiting for new episodes" instead of "Not found yet".
 */
export async function readRequestAiring(
  tx: Prisma.TransactionClient,
  now: Date,
  requests: readonly EnrichmentRequest[],
): Promise<Map<string, RequestAiring>> {
  const result = new Map<string, RequestAiring>();
  const wanted = requests.filter((r) => r.media.availability === "wanted");
  if (wanted.length === 0) return result;

  const { earliestMovieDate, episodesBySeries, episodesBySeason } =
    await loadAiringLookups(tx, wanted);
  const todayIso = isoDate(now);
  const currentYear = now.getUTCFullYear();

  for (const req of wanted) {
    const airing =
      req.media.kind === "movie"
        ? airingForMovie(
            req,
            earliestMovieDate.get(req.mediaId),
            todayIso,
            currentYear,
          )
        : req.media.kind === "episode"
          ? airingForEpisode(req, now)
          : airingForCollection(
              req,
              req.media.kind === "series"
                ? (episodesBySeries.get(req.mediaId) ?? [])
                : (episodesBySeason.get(req.mediaId) ?? []),
              now,
            );
    if (airing !== undefined) result.set(req.id, airing);
  }
  return result;
}
