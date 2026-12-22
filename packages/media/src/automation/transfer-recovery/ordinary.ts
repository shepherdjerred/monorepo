import type { MediaAutomationContext } from "#automation/context.ts";
import { serializable } from "#automation/store.ts";
import type { AcquisitionAttempt } from "#generated/prisma/client.ts";
import { lockAcquisitionMedia } from "#infrastructure/acquisition-identity/locks.ts";
import { lockRuntimeAuthority } from "#infrastructure/runtime/authority.ts";
import { assertNoPendingSeriesPackPublicationV1 } from "#infrastructure/acquisition-identity/series-pack/publication/fence.ts";
import type {
  TorrentFile,
  TorrentObservation,
} from "#integrations/qbittorrent.ts";
import { sampleTransfer, recordTransferHealth } from "./observations.ts";
import { transferReady } from "#domain/transfer-health.ts";

export async function recordOrdinaryObservation(
  context: MediaAutomationContext,
  attempt: AcquisitionAttempt,
  operationId: string,
  {
    torrent,
    files,
    at,
  }: { torrent: TorrentObservation; files: TorrentFile[]; at: number },
) {
  const sample = await sampleTransfer(context, torrent, at);
  return serializable(context.db, async (tx) => {
    const { mediaIds } = attempt;
    await lockAcquisitionMedia(tx, mediaIds);
    await assertNoPendingSeriesPackPublicationV1(tx, { mediaIds });
    if (!(await lockRuntimeAuthority(tx, attempt.recoveryEpoch))) return false;
    const current = await tx.acquisitionAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
      include: { torrent: true },
    });
    const stored = current.torrent;
    if (
      stored === null ||
      current.state !== attempt.state ||
      current.torrentId !== attempt.torrentId ||
      (current.coordinatorOperationId ?? current.operationId) !== operationId ||
      !stored.owned ||
      stored.ownershipEpoch !== attempt.recoveryEpoch ||
      ["removing", "removed"].includes(stored.state) ||
      ![torrent.infohash_v1, torrent.infohash_v2].includes(stored.infoHash)
    )
      return false;
    if (!(await recordTransferHealth(tx, current, stored, sample)))
      return "stale" as const;
    await tx.torrent.update({
      where: { id: stored.id },
      data: {
        observation: { torrent, files },
        observedAt: new Date(sample.at),
        state: transferReady(torrent) ? "seeding" : "downloading",
      },
    });
    return true;
  });
}
