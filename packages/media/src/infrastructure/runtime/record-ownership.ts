import type { Prisma } from "#generated/prisma/client.ts";

/** Media owns these records: every target is a resolved default one, and every file is owned. */
export async function recordsOwned(
  tx: Prisma.TransactionClient,
  input: {
    mediaIds: readonly string[];
    assetIds?: readonly string[];
  },
): Promise<boolean> {
  const mediaIds = [...new Set(input.mediaIds)];
  const assetIds = [...new Set(input.assetIds)];
  const intents = await tx.mediaIntent.count({
    where: {
      mediaId: { in: mediaIds },
      edition: "default",
      editionRootId: { not: null },
    },
  });
  if (intents !== mediaIds.length) return false;
  const assets = await tx.libraryAsset.count({
    where: {
      id: { in: assetIds },
      edition: "default",
      editionRootId: { not: null },
      owned: true,
    },
  });
  return assets === assetIds.length;
}
