import type { Prisma } from "#generated/prisma/client.ts";
import type { ArrivingFrom } from "#shared/legacy-handover/contract.ts";

type Root = { kind: string; tmdbId: number | null };

/**
 * Which of these titles Sonarr or Radarr is still bringing in. Until one of
 * them lets go of a title, Media keeps what was asked of it and fetches nothing.
 */
export async function arrivingTitles(
  db: Pick<Prisma.TransactionClient, "legacyTitle">,
  roots: readonly Root[],
): Promise<(root: Root) => ArrivingFrom | undefined> {
  const rows = await db.legacyTitle.findMany({
    where: {
      state: { not: "handed_over" },
      tmdbId: {
        in: roots.flatMap((root) =>
          root.tmdbId === null ? [] : [root.tmdbId],
        ),
      },
    },
    select: { kind: true, tmdbId: true },
  });
  const arriving = new Set(rows.map((row) => titleKey(row)));
  return (root) =>
    arriving.has(titleKey(root))
      ? root.kind === "movie"
        ? "Radarr"
        : "Sonarr"
      : undefined;
}

function titleKey(root: Root) {
  return `${root.kind}:${String(root.tmdbId)}`;
}
