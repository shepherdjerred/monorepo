import type { MediaItem, Prisma } from "#generated/prisma/client.ts";
import { lockCanonicalMedia } from "#infrastructure/editions/locks.ts";
import { requestMonitoring } from "#infrastructure/library-monitoring/intent.ts";
import { effectiveRequestWhere } from "#infrastructure/request-claims.ts";
import { findCatalogSeason } from "./catalog-rows.ts";

/**
 * Locks every row a page can write. TMDB renumbers episodes and moves them
 * between seasons, so an episode is matched by its TMDB ID and may arrive from
 * any season of this series, or from none after TMDB dropped and restored it.
 */
export async function lockCatalogPage(
  tx: Prisma.TransactionClient,
  seriesId: string,
  season: { id: number; season_number: number },
  page: readonly { id: number; episode_number: number }[],
) {
  const previousSeason = await findCatalogSeason(tx, seriesId, season);
  const episodes = await tx.mediaItem.findMany({
    where: { kind: "episode", tmdbId: { in: page.map((item) => item.id) } },
    include: { parent: { select: { kind: true, parentId: true } } },
  });
  if (
    episodes.some(
      ({ parent }) =>
        parent !== null &&
        (parent.kind !== "season" || parent.parentId !== seriesId),
    )
  )
    throw new Error("Catalog episode belongs to another series");
  const placeholders =
    previousSeason === null
      ? []
      : await tx.mediaItem.findMany({
          where: {
            kind: "episode",
            parentId: previousSeason.id,
            seasonNumber: season.season_number,
            episodeNumber: { in: page.map((item) => item.episode_number) },
            tmdbId: null,
          },
        });
  // Root is already held. Acquire the complete existing set once before
  // upserting any row; upstream episode order is not the database lock order.
  await lockCanonicalMedia(tx, [
    ...(previousSeason === null ? [] : [previousSeason.id]),
    ...episodes.map((item) => item.id),
    ...placeholders.map((item) => item.id),
  ]);
  return previousSeason;
}

/**
 * Takes the episodes TMDB no longer lists out of a finished season. A number
 * left behind would clash with a renumbered episode and block every download
 * of the series. The row keeps its files, requests and watch history.
 */
export async function detachRemovedEpisodes(
  tx: Prisma.TransactionClient,
  seasonId: string,
  listed: readonly { id: number }[],
): Promise<boolean> {
  // An empty season is more likely a gap in TMDB than every episode vanishing.
  if (listed.length === 0) return false;
  const removed = await tx.mediaItem.findMany({
    where: {
      kind: "episode",
      parentId: seasonId,
      tmdbId: { not: null, notIn: listed.map((episode) => episode.id) },
    },
    select: { id: true },
  });
  if (removed.length === 0) return false;
  const ids = removed.map((episode) => episode.id);
  await lockCanonicalMedia(tx, ids);
  await tx.mediaItem.updateMany({
    where: { id: { in: ids } },
    data: {
      parentId: null,
      seasonNumber: null,
      episodeNumber: null,
      version: { increment: 1 },
    },
  });
  await tx.mediaIntent.updateMany({
    where: { mediaId: { in: ids }, edition: "default" },
    data: { monitoring: false, generation: { increment: 1 } },
  });
  return true;
}

/** An episode TMDB lists again is wanted again if someone still asks for it. */
export async function restoreEpisodeMonitoring(
  tx: Prisma.TransactionClient,
  existing: Pick<MediaItem, "id" | "parentId"> | null,
): Promise<void> {
  if (existing?.parentId !== null) return;
  const where = {
    mediaId_edition: { mediaId: existing.id, edition: "default" },
  };
  const intent = await tx.mediaIntent.findUnique({ where });
  if (intent === null) return;
  const requests = await tx.mediaRequest.count({
    where: { mediaId: existing.id, ...effectiveRequestWhere },
  });
  if (!requestMonitoring(intent, requests)) return;
  await tx.mediaIntent.update({
    where,
    data: { monitoring: true, generation: { increment: 1 } },
  });
}
