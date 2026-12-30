import type {
  AcquisitionAttempt,
  Prisma,
  Torrent,
} from "#generated/prisma/client.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import {
  activelyDownloading,
  observeTransfer,
  TransferHealthSchema,
} from "#domain/transfer-health.ts";
import type { TorrentObservation } from "#integrations/qbittorrent.ts";
import { queueOperation } from "#automation/store.ts";
import { hasApplicationSeedingPolicy } from "#integrations/qbittorrent-policy.ts";
import { emitRequestStalledNotification } from "#automation/notifications/dispatch/stalled.ts";
import { z } from "zod";

const searchInterval = 30 * 60_000;
const failedState = (state: string) =>
  state === "error" || state === "missingFiles";

async function isolatedFailure(
  context: MediaAutomationContext,
  torrent: TorrentObservation,
  acquisitionEnabled: () => Promise<boolean>,
  signal?: AbortSignal,
) {
  if (
    !failedState(torrent.state) ||
    !hasApplicationSeedingPolicy(torrent) ||
    !(await acquisitionEnabled()) ||
    !(await context.qbittorrent.canDownload(signal))
  )
    return false;
  const ownedCategory = await context.qbittorrent.list(signal);
  const failures = ownedCategory.filter((item) => failedState(item.state));
  return (
    failures.length === 1 &&
    failures[0]?.hash === torrent.hash &&
    ownedCategory.some(
      (item) =>
        item.hash !== torrent.hash &&
        ["downloading", "uploading", "stalledUP"].includes(item.state),
    )
  );
}

export async function sampleTransfer(
  context: MediaAutomationContext,
  torrent: TorrentObservation,
  at: number,
  signal?: AbortSignal,
) {
  let acquisitionCheck: Promise<boolean> | undefined;
  const acquisitionEnabled = () =>
    (acquisitionCheck ??= context.gates.acquisition());
  const usable =
    torrent.progress === 1 ||
    !activelyDownloading(torrent.state) ||
    (hasApplicationSeedingPolicy(torrent) &&
      (await acquisitionEnabled()) &&
      (await context.qbittorrent.canDownload(signal)));
  return {
    at,
    state: usable ? torrent.state : "unavailable",
    progress: torrent.progress,
    size: torrent.size,
    isolatedFailure: await isolatedFailure(
      context,
      torrent,
      acquisitionEnabled,
      signal,
    ),
  };
}

// Called under the same serializable scope and ownership guards as
// the observation itself. Recovery can issue a search, never a direct add.
export async function recordTransferHealth(
  tx: Prisma.TransactionClient,
  attempt: AcquisitionAttempt,
  torrent: Torrent,
  sample: Awaited<ReturnType<typeof sampleTransfer>>,
) {
  if (
    attempt.state !== "downloading" ||
    attempt.filePlan !== null ||
    torrent.id !== attempt.torrentId ||
    !torrent.owned
  )
    return true;
  const where = { attemptId: attempt.id };
  const prior = await tx.transferRecovery.findUnique({ where });
  if (prior !== null && prior.infoHash !== torrent.infoHash)
    throw new Error("Transfer identity changed within an attempt");
  const previous =
    prior === null ? null : TransferHealthSchema.parse(prior.health);
  const health = observeTransfer(previous, sample);
  if (health === previous)
    return (
      previous.phase === "completed" &&
      sample.progress === 1 &&
      sample.at >= previous.at
    );
  await tx.transferRecovery.upsert({
    where,
    create: { ...where, infoHash: torrent.infoHash, health },
    update: { health, ...(health.replace ? {} : { nextSearchAt: null }) },
  });
  await maybeSeekReplacement(tx, attempt, { health, previous, prior });
  return true;
}

async function maybeSeekReplacement(
  tx: Prisma.TransactionClient,
  attempt: AcquisitionAttempt,
  input: {
    health: z.output<typeof TransferHealthSchema>;
    previous: z.output<typeof TransferHealthSchema> | null;
    prior: {
      nextSearchAt: Date | null;
      searchOperationId: string | null;
    } | null;
  },
): Promise<void> {
  if (
    !input.health.replace ||
    (input.prior?.nextSearchAt?.getTime() ?? 0) > input.health.at
  ) {
    return;
  }
  const targetMediaId = await seekReplacement(
    tx,
    attempt,
    input.health.at,
    input.prior?.searchOperationId,
  );
  if (targetMediaId !== null && input.previous?.replace !== true) {
    await emitRequestStalledNotification(tx, {
      mediaId: targetMediaId,
      reason: input.health.phase,
      attemptId: attempt.id,
    });
  }
}

async function seekReplacement(
  tx: Prisma.TransactionClient,
  attempt: AcquisitionAttempt,
  at: number,
  previous: string | null | undefined,
): Promise<string | null> {
  if (previous != null) {
    const search = await tx.operation.findUniqueOrThrow({
      where: { id: previous },
      select: { status: true },
    });
    if (["running", "queued"].includes(search.status)) return null;
  }
  // The original stays active if there are no acceptable alternatives. Never
  // fan out a stalled pack into one speculative replacement per episode.
  const overlap = await tx.transferRecovery.findFirst({
    where: { successorId: attempt.id, retiredAt: null },
  });
  if (overlap !== null) return null;
  const coordinator = await tx.operation.findUniqueOrThrow({
    where: { id: attempt.operationId },
    select: { targetId: true },
  });
  const mediaId = coordinator.targetId;
  if (mediaId === null || !attempt.mediaIds.includes(mediaId)) return null;
  const target = await tx.mediaIntent.findUniqueOrThrow({
    where: { mediaId_edition: { mediaId, edition: attempt.edition } },
  });
  const generations = z.record(z.string(), z.int()).parse(attempt.generations);
  if (
    target.generation !== generations[mediaId] ||
    !target.desiredPresence ||
    !target.monitoring ||
    target.intentionallyRemovedAt !== null
  )
    return null;
  const searchOperationId = await queueOperation(tx, {
    key: `transfer-recovery:${attempt.id}:${String(at)}`,
    kind: "reconcile_media",
    targetId: mediaId,
    payload: {
      mediaId,
      generation: target.generation,
    },
  });
  await tx.transferRecovery.update({
    where: { attemptId: attempt.id },
    data: { searchOperationId, nextSearchAt: new Date(at + searchInterval) },
  });
  return mediaId;
}
