import type { LegacyHandoverContext } from "./context.ts";

/**
 * Keeps Maintainerr away from what the owner asked Media for, or chose to
 * keep. It still cleans up everything else, including titles Media only
 * follows because Sonarr used to.
 */
export async function reconcileExclusions(
  context: Pick<
    LegacyHandoverContext,
    "db" | "serverMachineId" | "maintainerr"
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
  const bindings = await db.plexBinding.findMany({
    where: { serverMachineId, mediaId: { in: [...roots] } },
    select: { ratingKey: true },
  });
  const protectedKeys = new Set(bindings.map((binding) => binding.ratingKey));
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
