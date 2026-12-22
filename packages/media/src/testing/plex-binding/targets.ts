import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import type { Database } from "#infrastructure/database.ts";
import { canonicalRootId } from "#infrastructure/editions/locks.ts";
import { CatalogReferenceSchema } from "#shared/acquisition/catalog.ts";

type CanonicalTargetItem = Prisma.MediaItemGetPayload<{
  include: { parent: { include: { parent: true } } };
}>;

function canonicalTmdbReferences(item: CanonicalTargetItem) {
  const root =
    item.kind === "movie" ? item : (item.parent?.parent ?? item.parent ?? item);
  if (root.tmdbId === null) return [];
  return [
    CatalogReferenceSchema.parse({
      kind: item.kind === "movie" ? "movie" : "series",
      namespace: "tmdb",
      value: String(root.tmdbId),
    }),
  ];
}

function episodeCoordinate(
  mediaId: string,
  rootId: string,
  item: CanonicalTargetItem,
) {
  const ext = z
    .object({ tmdbEpisodeId: z.number().int().optional() })
    .safeParse(item.externalIds);
  return {
    mediaId,
    seriesId: rootId,
    seasonNumber: item.seasonNumber ?? 1,
    episodeNumber: item.episodeNumber ?? 1,
    tmdbEpisodeId: ext.success ? (ext.data.tmdbEpisodeId ?? null) : null,
  };
}

function buildCanonicalTarget(
  mediaId: string,
  item: CanonicalTargetItem | undefined,
) {
  if (item === undefined || (item.kind !== "movie" && item.kind !== "episode"))
    throw new Error(`Fixture canonical target missing: ${mediaId}`);
  const rootId = canonicalRootId(item);
  if (rootId === null) throw new Error(`Missing canonical root for ${mediaId}`);
  const base = {
    scope: { mediaId, edition: "default" as const },
    canonicalRootId: rootId,
    references: canonicalTmdbReferences(item),
  };
  return item.kind === "movie"
    ? { kind: "movie" as const, ...base }
    : {
        kind: "episode" as const,
        ...base,
        coordinate: episodeCoordinate(mediaId, rootId, item),
      };
}

export async function readFixtureCanonicalTargets(
  db: Database,
  mediaIds: readonly string[],
) {
  const items = await db.mediaItem.findMany({
    where: { id: { in: [...mediaIds] } },
    include: { parent: { include: { parent: true } } },
  });
  const byId = new Map(items.map((item) => [item.id, item]));
  return mediaIds.map((mediaId) =>
    buildCanonicalTarget(mediaId, byId.get(mediaId)),
  );
}
