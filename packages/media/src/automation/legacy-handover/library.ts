import type { MediaItem } from "#generated/prisma/client.ts";
import type { Database } from "#infrastructure/database.ts";
import type { LegacyTitle } from "#domain/legacy-handover/step.ts";
import { arrivingTitles } from "#infrastructure/legacy-handover/arriving.ts";
import { CAPACITY_ROOTS } from "#shared/capacity/contract.ts";

/** Sonarr and Radarr mount the same two library folders as Media elsewhere. */
const LEGACY_ROOTS = [
  ["/movies/", `${CAPACITY_ROOTS.movies}/`],
  ["/tv/", `${CAPACITY_ROOTS.tv}/`],
] as const;

function libraryPath(legacyPath: string): string {
  for (const [legacy, library] of LEGACY_ROOTS)
    if (legacyPath.startsWith(legacy))
      return `${library}${legacyPath.slice(legacy.length)}`;
  throw new Error("The old app keeps a file outside the shared library");
}

/** How many of a title's files the library scan has not adopted yet. */
export async function unknownFiles(
  db: Database,
  legacyPaths: readonly string[],
): Promise<number> {
  const paths = legacyPaths.map((path) => libraryPath(path));
  const known = await db.libraryAsset.count({
    where: { path: { in: paths }, state: "published" },
  });
  return paths.length - known;
}

/** Items a title covers: the movie itself, or every episode of the series. */
export function titleLeaves(title: Pick<LegacyTitle, "kind" | "tmdbId">) {
  const root = { kind: title.kind, tmdbId: title.tmdbId };
  return title.kind === "movie"
    ? root
    : { kind: "episode" as const, parent: { parent: root } };
}

export async function isDownloadingInMedia(
  db: Database,
  title: Pick<LegacyTitle, "kind" | "tmdbId">,
): Promise<boolean> {
  const reservation = await db.acquisitionReservation.findFirst({
    where: { media: titleLeaves(title) },
    select: { mediaId: true },
  });
  return reservation !== null;
}

/** Sonarr or Radarr is still fetching the movie, or the episode's series. */
export async function arrivesElsewhere(
  { db }: { db: Database },
  media: Pick<MediaItem, "id" | "kind" | "tmdbId">,
): Promise<boolean> {
  const root =
    media.kind === "movie"
      ? media
      : await db.mediaItem.findFirst({
          where: {
            kind: "series",
            children: { some: { children: { some: { id: media.id } } } },
          },
          select: { kind: true, tmdbId: true },
        });
  if (root === null) return false;
  const arriving = await arrivingTitles(db, [root]);
  return arriving(root) !== undefined;
}
