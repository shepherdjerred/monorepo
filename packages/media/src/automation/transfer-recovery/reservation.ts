import type { Prisma, AcquisitionAttempt } from "#generated/prisma/client.ts";
import { TransferHealthSchema } from "#domain/transfer-health.ts";
import { CandidateSourceEvidenceSchema } from "#shared/acquisition/identity.ts";
import { z } from "zod";
import type { MediaAutomationContext } from "#automation/context.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import {
  RankedCandidateUnavailable,
  type RankedPack,
} from "#automation/acquisition-management/series-pack/ranked-selection.ts";

type DB = Prisma.TransactionClient;

export async function claimableReservation(
  tx: Prisma.TransactionClient,
  context: MediaAutomationContext,
  {
    input,
    rankedPack,
    proposedIds,
    proposed,
  }: {
    input: { mediaId: string; operationId: string };
    rankedPack: RankedPack;
    proposedIds: string[];
    proposed: { sourceEvidence: unknown };
  },
) {
  const existing = await tx.acquisitionReservation.findUnique({
    where: targetWhere(defaultScope(input.mediaId)),
    include: { attempt: true },
  });
  if (existing === null) return null;
  // Only the automatic ranked path guarantees rollback on a declined pack.
  if (
    rankedPack === undefined ||
    !(await replacesReservation(tx, existing.attemptId, input.operationId))
  )
    return false;
  if (
    !(await releaseStalledReservation(tx, existing.attempt, {
      operationId: input.operationId,
      mediaIds: proposedIds,
      sourceEvidence: proposed.sourceEvidence,
      now: context.now?.().getTime() ?? Date.now(),
    }))
  )
    throw new RankedCandidateUnavailable(
      "Stalled transfer recovered or coverage changed",
    );
  return existing;
}

// A provider can relist the same swarm under another GUID. Its source is
// already retained by qBit. Retrying the same hash cannot create a second
// independent transfer, even after a search continuation or while another
// attempt still owns the torrent in qBittorrent.
export async function heldTransferHashes(
  db: DB,
  target: { mediaId: string; edition: string },
) {
  const [recoveries, owned] = await Promise.all([
    db.transferRecovery.findMany({
      where: {
        attempt: { mediaIds: { has: target.mediaId }, edition: target.edition },
        OR: [
          { successorId: { not: null } },
          { searchOperationId: { not: null } },
        ],
      },
      select: { infoHash: true },
    }),
    db.torrent.findMany({
      where: {
        owned: true,
        state: { not: "removed" },
        attempts: {
          some: {
            mediaIds: { has: target.mediaId },
            edition: target.edition,
          },
        },
      },
      select: { infoHash: true },
    }),
  ]);
  return new Set([
    ...recoveries.map((row) => row.infoHash.toLowerCase()),
    ...owned.map((row) => row.infoHash.toLowerCase()),
  ]);
}

export async function replacesReservation(
  tx: DB,
  attemptId: string,
  operationId: string,
) {
  const recovery = await tx.transferRecovery.findUnique({
    where: { searchOperationId: operationId },
  });
  return recovery?.attemptId === attemptId && recovery.successorId === null;
}

// This runs in the reservation transaction. An unsuccessful selection must
// roll back the release of every old reservation, including pack members.
export async function releaseStalledReservation(
  tx: DB,
  attempt: AcquisitionAttempt,
  input: {
    operationId: string;
    mediaIds: string[];
    sourceEvidence: unknown;
    now: number;
  },
) {
  if (
    attempt.state !== "downloading" ||
    attempt.torrentId === null ||
    attempt.filePlan !== null ||
    attempt.mediaIds.length !== input.mediaIds.length ||
    !attempt.mediaIds.every((id) => input.mediaIds.includes(id))
  )
    return false;
  const recovery = await tx.transferRecovery.findUnique({
    where: { searchOperationId: input.operationId },
  });
  if (recovery?.attemptId !== attempt.id || recovery.successorId !== null)
    return false;
  const health = TransferHealthSchema.parse(recovery.health);
  if (
    !health.replace ||
    !["stalled", "missing", "failed"].includes(health.phase) ||
    input.now < health.at ||
    input.now - health.at > 120_000
  )
    return false;
  const source = CandidateSourceEvidenceSchema.safeParse(input.sourceEvidence);
  if (!source.success || source.data.infoHash === recovery.infoHash)
    return false;
  return releaseIsolated(
    tx,
    attempt,
    {
      torrentId: attempt.torrentId,
      infoHash: recovery.infoHash,
    },
    source.data.infoHash,
  );
}

async function releaseIsolated(
  tx: DB,
  attempt: AcquisitionAttempt,
  input: { torrentId: string; infoHash: string },
  nextHash: string,
) {
  const current = await tx.torrent.findUniqueOrThrow({
    where: { id: input.torrentId },
  });
  if (
    !current.owned ||
    current.infoHash !== input.infoHash ||
    current.state !== "downloading" ||
    (await tx.torrent.count({ where: { infoHash: nextHash } })) !== 0 ||
    (await tx.acquisitionAttempt.count({
      where: { torrentId: current.id },
    })) !== 1 ||
    (await tx.libraryAsset.count({ where: { torrentId: current.id } })) !== 0 ||
    (await tx.transferRecovery.count({
      where: { successorId: attempt.id, retiredAt: null },
    })) !== 0
  )
    return false;
  const generations = z.record(z.string(), z.int()).parse(attempt.generations);
  const reservations = await tx.acquisitionReservation.findMany({
    where: { attemptId: attempt.id },
    include: { target: true },
  });
  if (
    reservations.length !== attempt.mediaIds.length ||
    reservations.some(
      ({ target, generation, mediaId }) =>
        !attempt.mediaIds.includes(mediaId) ||
        generation !== generations[mediaId] ||
        target.generation !== generation ||
        !target.desiredPresence ||
        !target.monitoring ||
        target.intentionallyRemovedAt !== null,
    )
  )
    return false;
  await tx.acquisitionAttempt.update({
    where: { id: attempt.id, state: "downloading" },
    data: { state: "obsolete" },
  });
  const released = await tx.acquisitionReservation.deleteMany({
    where: { attemptId: attempt.id },
  });
  if (released.count !== reservations.length)
    throw new Error("Transfer reservation changed during replacement");
  return true;
}

export async function linkReplacement(
  tx: DB,
  existing: { attemptId: string } | null,
  successor: string,
) {
  if (existing === null) return;
  const predecessor = existing.attemptId;
  await tx.transferRecovery.update({
    where: { attemptId: predecessor, AND: { successorId: null } },
    data: { successorId: successor },
  });
  await tx.applicationEvent.create({
    data: {
      kind: "transfer_replaced",
      dedupeKey: `transfer-replaced:${predecessor}`,
      payload: { predecessor, successor },
    },
  });
}
