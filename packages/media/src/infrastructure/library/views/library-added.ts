import { Prisma } from "#generated/prisma/client.ts";

type AddedAtTx = Pick<Prisma.TransactionClient, "$executeRaw">;

/**
 * Recomputes and stores `MediaItem."addedAt"` for the movie or series roots of
 * the given media IDs (roots, seasons, or episodes).
 *
 * For each movie or episode with a current default-edition file, arrival is the
 * earliest `LibraryAsset."createdAt"` ever recorded for it (upgrades keep
 * earlier coverage rows as `current = false`, so an upgrade does not move a
 * title). A root's `addedAt` is the latest arrival among its currently playable
 * parts, or `null` when none remain.
 */
export async function syncRootMediaAddedAt(
  tx: AddedAtTx,
  mediaIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(mediaIds)];
  if (ids.length === 0) return;
  await tx.$executeRaw(Prisma.sql`
    WITH input_ids AS (
      SELECT unnest(ARRAY[${Prisma.join(ids)}]::text[]) AS id
    ),
    roots AS (
      SELECT DISTINCT COALESCE(p2.id, p1.id, m.id) AS id
      FROM input_ids i
      JOIN "MediaItem" m ON m.id = i.id
      LEFT JOIN "MediaItem" p1 ON p1.id = m."parentId"
      LEFT JOIN "MediaItem" p2 ON p2.id = p1."parentId"
      WHERE COALESCE(p2.kind, p1.kind, m.kind) IN ('movie', 'series')
    ),
    tree AS (
      SELECT r.id AS "rootId", r.id AS "mediaId"
      FROM roots r
      UNION ALL
      SELECT child."parentId", child.id
      FROM "MediaItem" child
      JOIN roots r ON r.id = child."parentId"
      UNION ALL
      SELECT child."parentId", grandchild.id
      FROM "MediaItem" grandchild
      JOIN "MediaItem" child ON child.id = grandchild."parentId"
      JOIN roots r ON r.id = child."parentId"
    ),
    computed AS (
      SELECT r.id AS "rootId", MAX(arrival."addedAt") AS "addedAt"
      FROM roots r
      LEFT JOIN tree ON tree."rootId" = r.id
      LEFT JOIN LATERAL (
        SELECT MIN(asset."createdAt") AS "addedAt"
        FROM "AssetCoverage" coverage
        JOIN "LibraryAsset" asset ON asset.id = coverage."assetId"
        WHERE coverage."mediaId" = tree."mediaId"
          AND coverage.edition = 'default'
        HAVING BOOL_OR(coverage."current")
      ) arrival ON true
      GROUP BY r.id
    )
    UPDATE "MediaItem" m
    SET "addedAt" = computed."addedAt"
    FROM computed
    WHERE m.id = computed."rootId"
      AND m."addedAt" IS DISTINCT FROM computed."addedAt"
  `);
}

/** Shared tail after writing a published `LibraryAsset`: mark items importing, refresh `addedAt`, and log `files_published`. */
export async function recordPublishedMediaItems(
  tx: Prisma.TransactionClient,
  input: {
    mediaIds: readonly string[];
    assetId: string;
    previousAssetId: string | null;
    mirrorImporting: () => Promise<void>;
  },
): Promise<void> {
  await tx.mediaItem.updateMany({
    where: { id: { in: [...input.mediaIds] } },
    data: { availability: "importing", version: { increment: 1 } },
  });
  await input.mirrorImporting();
  await syncRootMediaAddedAt(tx, input.mediaIds);
  await tx.applicationEvent.createMany({
    data: input.mediaIds.map((mediaId) => ({
      mediaId,
      kind: "files_published",
      payload: {
        assetId: input.assetId,
        previousAssetId: input.previousAssetId,
      },
    })),
  });
}
