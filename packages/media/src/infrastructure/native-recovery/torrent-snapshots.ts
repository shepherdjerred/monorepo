import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import { StoredTorrentObservationSchema } from "#integrations/qbittorrent.ts";
import { normalizeTorrentObservation } from "#migration/capture/torrent-capture.ts";
import { torrentIdentity } from "#migration/handoff-network/torrents.ts";
import { nativeAttempt } from "./snapshots.ts";

export async function snapshotNativeTorrents(
  tx: Prisma.TransactionClient,
  assetIds: string[],
  options: {
    take?: number;
    enforceBounds?: boolean;
    boundsMessage?: string;
    invalidMessage: string;
  },
) {
  const rows = await tx.torrent.findMany({
    where: { assets: { some: { id: { in: assetIds } } } },
    include: { attempts: { orderBy: { id: "asc" }, take: 101 } },
    orderBy: { id: "asc" },
    ...(options.take === undefined ? {} : { take: options.take }),
  });
  if (
    options.enforceBounds === true &&
    (rows.length > 25 || rows.some((row) => row.attempts.length > 100))
  )
    throw new Error(
      options.boundsMessage ?? "Native torrent evidence bound exceeded",
    );
  return rows.map((row) => {
    const observed = z
      .object({ torrent: StoredTorrentObservationSchema })
      .parse(row.observation);
    const normalized = normalizeTorrentObservation(observed.torrent);
    if (normalized.kind !== "torrent") throw new Error(options.invalidMessage);
    return {
      id: row.id,
      infoHash: row.infoHash,
      qbittorrentId: row.qbittorrentId,
      state: row.state,
      owned: row.owned,
      ownershipEpoch: row.ownershipEpoch,
      seedingPolicy: row.seedingPolicy,
      observation: { identity: torrentIdentity(normalized) },
      attempts: row.attempts.map((attempt) => nativeAttempt(attempt)),
    };
  });
}
