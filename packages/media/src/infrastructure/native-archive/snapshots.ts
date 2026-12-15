import type { Prisma } from "#generated/prisma/client.ts";
import {
  loadNativeMediaItems,
  serializeNativeMediaItem,
} from "#infrastructure/native-recovery/snapshots.ts";
import { snapshotNativeTorrents } from "#infrastructure/native-recovery/torrent-snapshots.ts";

export async function archiveMedia(
  tx: Prisma.TransactionClient,
  ids: string[],
) {
  const rows = await loadNativeMediaItems(tx, ids);
  if (
    rows.length !== ids.length ||
    rows.some((row) => !["movie", "episode"].includes(row.kind))
  )
    throw new Error("Archive coverage has unresolved leaves");
  return rows.map((row) => serializeNativeMediaItem(row));
}
export async function archiveTorrents(
  tx: Prisma.TransactionClient,
  assetIds: string[],
) {
  return snapshotNativeTorrents(tx, assetIds, {
    take: 26,
    enforceBounds: true,
    boundsMessage: "Archive torrent evidence bound exceeded",
    invalidMessage: "Archive torrent evidence invalid",
  });
}
