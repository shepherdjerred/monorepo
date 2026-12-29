import type { Prisma } from "#generated/prisma/client.ts";
import { syncRootMediaAddedAt } from "#infrastructure/library/views/library-added.ts";

export type AvailabilityTx = Pick<
  Prisma.TransactionClient,
  | "mediaItem"
  | "mediaIntent"
  | "acquisitionReservation"
  | "assetCoverage"
  | "$executeRaw"
>;

const WITHOUT_FILE = new Set(["wanted", "searching", "removed"]);

/**
 * A title whose file is on disk is available, whoever put it there. Without
 * this a wanted title that another app downloaded would be fetched again.
 */
export async function markAvailable(
  tx: AvailabilityTx,
  mediaId: string,
): Promise<void> {
  const where = { mediaId_edition: { mediaId, edition: "default" } };
  const intent = await tx.mediaIntent.findUnique({ where });
  if (intent === null || !WITHOUT_FILE.has(intent.availability)) return;
  // A download in progress finishes or fails on its own.
  const reserved = await tx.acquisitionReservation.count({
    where: { mediaId },
  });
  if (reserved > 0) return;
  await tx.mediaIntent.update({
    where,
    data: {
      availability: "available",
      desiredPresence: true,
      monitoring: true,
      intentionallyRemovedAt: null,
      generation: { increment: 1 },
      version: { increment: 1 },
    },
  });
  await tx.mediaItem.update({
    where: { id: mediaId },
    data: { availability: "available", version: { increment: 1 } },
  });
}

/**
 * A known file keeps the episodes it was recorded with. Its name still carries
 * the old number after TMDB renumbers, so reading the name again would attach
 * it to a different episode.
 */
export async function restoreRecordedCoverage(
  tx: AvailabilityTx,
  assetId: string,
): Promise<boolean> {
  const recorded = await tx.assetCoverage.findMany({ where: { assetId } });
  const changedMediaIds: string[] = [];
  for (const row of recorded) {
    const current =
      row.current ||
      (await tx.assetCoverage.findFirst({
        where: { mediaId: row.mediaId, edition: "default", current: true },
        select: { assetId: true },
      })) === null;
    if (!current) continue;
    if (!row.current) {
      await tx.assetCoverage.update({
        where: { assetId_mediaId: { assetId, mediaId: row.mediaId } },
        data: { current: true },
      });
      changedMediaIds.push(row.mediaId);
    }
    await markAvailable(tx, row.mediaId);
  }
  if (changedMediaIds.length > 0)
    await syncRootMediaAddedAt(tx, changedMediaIds);
  return recorded.length > 0;
}
