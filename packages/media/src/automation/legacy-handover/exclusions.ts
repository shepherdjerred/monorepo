import { IntegrationError } from "#integrations/http.ts";
import type { LegacyHandoverContext } from "./context.ts";

/**
 * Keeps Maintainerr away from what the owner asked Media for, or chose to
 * keep. It still cleans up everything else, including titles Media only
 * follows because Sonarr used to.
 */
export async function reconcileExclusions(
  context: Pick<
    LegacyHandoverContext,
    "db" | "serverMachineId" | "maintainerr" | "plex"
  >,
): Promise<{ added: number; removed: number }> {
  const { db, serverMachineId, maintainerr } = context;
  if (serverMachineId === undefined)
    throw new Error("The Plex server identity is not configured");
  const owners = await db.mediaUser.findMany({
    where: { role: "owner" },
    select: { id: true },
  });
  const wanted = await db.mediaItem.findMany({
    where: {
      OR: [
        {
          requests: {
            some: {
              user: { role: "owner" },
              origin: "person",
              active: true,
              direct: true,
              excluded: false,
            },
          },
        },
        // The library scan also marks what it finds as kept, but names nobody.
        {
          intents: {
            some: {
              libraryKeep: true,
              libraryPolicyActorId: { in: owners.map((owner) => owner.id) },
            },
          },
        },
      ],
    },
    select: {
      id: true,
      kind: true,
      parentId: true,
      parent: { select: { parentId: true } },
    },
  });
  // Maintainerr removes whole movies and shows, so protect the whole title.
  const roots = new Set(
    wanted.map((item) =>
      item.kind === "episode"
        ? (item.parent?.parentId ?? item.id)
        : (item.parentId ?? item.id),
    ),
  );
  const protectedKeys = await plexTitles(context, serverMachineId, [...roots]);
  const existing = await db.legacyExclusion.findMany();
  const ours = new Set(existing.map((row) => row.plexRatingKey));
  let added = 0;
  let removed = 0;
  for (const plexRatingKey of protectedKeys) {
    if (ours.has(plexRatingKey)) continue;
    // Repeating an exclusion is harmless, so the row is written second.
    await maintainerr.exclude(plexRatingKey);
    await db.legacyExclusion.create({ data: { plexRatingKey } });
    added++;
  }
  for (const plexRatingKey of ours) {
    if (protectedKeys.has(plexRatingKey)) continue;
    await maintainerr.include(plexRatingKey);
    await db.legacyExclusion.delete({ where: { plexRatingKey } });
    removed++;
  }
  return { added, removed };
}

/** Plex's own number for each movie and show that has a file in Plex. */
async function plexTitles(
  context: Pick<LegacyHandoverContext, "db" | "plex">,
  serverMachineId: string,
  roots: string[],
): Promise<Set<string>> {
  const { db, plex } = context;
  const movies = await db.plexBinding.findMany({
    where: { serverMachineId, mediaId: { in: roots } },
    select: { ratingKey: true },
  });
  // Media links movies and episodes only, so an episode has to name its show.
  const episodes = await db.plexBinding.findMany({
    where: {
      serverMachineId,
      media: { kind: "episode", parent: { parentId: { in: roots } } },
    },
    select: {
      ratingKey: true,
      media: { select: { parent: { select: { parentId: true } } } },
    },
    orderBy: { verifiedAt: "asc" },
  });
  const newest = new Map(
    episodes.map(({ media, ratingKey }) => [media.parent?.parentId, ratingKey]),
  );
  const shows = await Promise.all(
    [...newest.values()].map((ratingKey) => showOf(plex, ratingKey)),
  );
  return new Set([
    ...movies.map((movie) => movie.ratingKey),
    ...shows.filter((show) => show !== null),
  ]);
}

async function showOf(
  plex: LegacyHandoverContext["plex"],
  episodeKey: string,
): Promise<string | null> {
  try {
    const { grandparentRatingKey } = await plex.metadata(episodeKey);
    if (grandparentRatingKey === undefined)
      throw new IntegrationError("plex", "invalid-response");
    return grandparentRatingKey;
  } catch (error) {
    // The episode has left Plex since the last inventory.
    if (error instanceof IntegrationError && error.status === 404) return null;
    throw error;
  }
}
