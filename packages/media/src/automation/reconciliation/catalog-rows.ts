import type { MediaItem, Prisma } from "#generated/prisma/client.ts";

/**
 * Finds an existing season row by canonical TMDB ID first, falling back to an
 * unscoped library-scan placeholder (`tmdbId: null`) for the same series and
 * season number so catalog refreshes attach canonical IDs in place.
 */
export async function findCatalogSeason(
  tx: Prisma.TransactionClient,
  seriesId: string,
  season: { id: number; season_number: number },
): Promise<MediaItem | null> {
  const canonical = await tx.mediaItem.findUnique({
    where: { kind_tmdbId: { kind: "season", tmdbId: season.id } },
  });
  if (
    canonical !== null &&
    (canonical.parentId !== seriesId ||
      canonical.seasonNumber !== season.season_number)
  )
    throw new Error("Catalog season identity conflicts with existing mapping");
  if (canonical !== null) return canonical;
  return tx.mediaItem.findFirst({
    where: {
      kind: "season",
      parentId: seriesId,
      seasonNumber: season.season_number,
      tmdbId: null,
    },
  });
}

/**
 * Finds an existing episode row by canonical TMDB ID first, falling back to a
 * library-scan placeholder (`tmdbId: null`) for the same season and episode
 * number so catalog refreshes never create duplicate episode rows.
 */
export async function findCatalogEpisode(
  tx: Prisma.TransactionClient,
  seasonId: string,
  episode: { id: number; season_number: number; episode_number: number },
): Promise<MediaItem | null> {
  const canonical = await tx.mediaItem.findUnique({
    where: { kind_tmdbId: { kind: "episode", tmdbId: episode.id } },
  });
  if (canonical !== null) return canonical;
  return tx.mediaItem.findFirst({
    where: {
      kind: "episode",
      parentId: seasonId,
      seasonNumber: episode.season_number,
      episodeNumber: episode.episode_number,
      tmdbId: null,
    },
  });
}

/** Upserts a season row in place when a canonical or placeholder row already exists. */
export function upsertCatalogSeason(
  tx: Prisma.TransactionClient,
  previous: MediaItem | null,
  data: {
    tmdbId: number;
    title: string;
    parentId: string;
    seasonNumber: number;
    originalLanguage: string | null;
  },
): Promise<MediaItem> {
  if (previous === null) {
    return tx.mediaItem.create({ data: { kind: "season", ...data } });
  }
  return tx.mediaItem.update({
    where: { id: previous.id },
    data,
  });
}

/** Upserts an episode row in place when a canonical or placeholder row already exists. */
export function upsertCatalogEpisode(
  tx: Prisma.TransactionClient,
  existing: MediaItem | null,
  fields: Prisma.MediaItemUncheckedCreateInput,
): Promise<MediaItem> {
  if (existing === null) {
    return tx.mediaItem.create({ data: fields });
  }
  return tx.mediaItem.update({
    where: { id: existing.id },
    data: { ...fields, version: { increment: 1 } },
  });
}
