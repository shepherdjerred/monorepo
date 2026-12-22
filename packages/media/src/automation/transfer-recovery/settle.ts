import path from "node:path";
import { z } from "zod";
import type { AcquisitionAttempt, Prisma } from "#generated/prisma/client.ts";
import { ownedTorrent } from "#automation/acquisition-management/ownership.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { lockRuntimeAuthority } from "#infrastructure/runtime/authority.ts";
import { hasApplicationSeedingPolicy } from "#integrations/qbittorrent-policy.ts";
import {
  activelyDownloading,
  TransferHealthSchema,
} from "#domain/transfer-health.ts";

const publicPolicy = z.strictObject({ kind: z.literal("public") });

// Round-robin one overlap per scheduled sweep, including private transfers
// whose seeding obligations remain with the existing seeding workflow.
export async function settleRedundantTransfer(
  context: MediaAutomationContext,
  epoch: number,
) {
  const next = await context.db.transferRecovery.findFirst({
    where: {
      successorId: { not: null },
      retiredAt: null,
      attempt: { recoveryEpoch: epoch },
    },
    orderBy: [{ updatedAt: "asc" }, { attemptId: "asc" }],
    select: { attemptId: true, successorId: true },
  });
  if (next?.successorId == null || !(await context.gates.acquisition())) return;
  const { attemptId, successorId } = next;
  const execution = context.plexBindingExecution();
  await context.qbittorrent.login(execution.signal);
  // No transaction retry around an external mutation.
  await context.db.$transaction(
    async (tx) => {
      if (!(await lockRuntimeAuthority(tx, epoch))) return;
      await tx.$queryRaw`SELECT "attemptId" FROM "TransferRecovery" WHERE "attemptId" = ${attemptId} FOR UPDATE`;
      const record = await tx.transferRecovery.findUniqueOrThrow({
        where: { attemptId },
        include: { attempt: true },
      });
      const old = record.attempt;
      if (
        record.retiredAt !== null ||
        record.successorId !== successorId ||
        old.state !== "obsolete" ||
        old.recoveryEpoch !== epoch ||
        old.filePlan !== null ||
        old.torrentId === null
      )
        return;
      await tx.transferRecovery.update({
        where: { attemptId },
        data: { updatedAt: new Date() },
      });
      const source = await isolatedSource(
        tx,
        old.torrentId,
        record.infoHash,
        epoch,
      );
      if (source === null) return;
      const observed = await context.qbittorrent.observe(
        source.infoHash,
        execution.signal,
      );
      if (
        observed === null ||
        observed.hash !== source.qbittorrentId ||
        !ownedTorrent(context, observed, old) ||
        !hasApplicationSeedingPolicy(observed)
      )
        return;
      if (
        observed.progress === 1 ||
        ["pausedDL", "stoppedDL"].includes(observed.state)
      ) {
        await tx.transferRecovery.update({
          where: { attemptId },
          data: { retiredAt: new Date() },
        });
        return;
      }
      if (!source.isPublic || !stoppable(observed.state)) return;
      if (
        !(await replacementStarted(context, tx, old, {
          successorId,
          signal: execution.signal,
        }))
      )
        return;
      if (!(await context.gates.acquisition())) return;
      execution.signal.throwIfAborted();
      await context.qbittorrent.stopRedundant(
        observed,
        {
          attemptId,
          operationId: old.operationId,
          savePath: path.join(context.downloadRoot, "media", attemptId),
        },
        execution.signal,
      );
    },
    { timeout: 30_000 },
  );
}

function stoppable(state: string) {
  return (
    activelyDownloading(state) || state === "error" || state === "missingFiles"
  );
}

async function isolatedSource(
  tx: Prisma.TransactionClient,
  id: string,
  hash: string,
  epoch: number,
) {
  await tx.$queryRaw`SELECT id FROM "Torrent" WHERE id = ${id} FOR UPDATE`;
  const source = await tx.torrent.findUniqueOrThrow({
    where: { id },
    include: { _count: { select: { assets: true, attempts: true } } },
  });
  if (
    !source.owned ||
    source.ownershipEpoch !== epoch ||
    source.infoHash !== hash ||
    source._count.attempts !== 1 ||
    source._count.assets !== 0 ||
    ["removed", "removing"].includes(source.state)
  )
    return null;
  const provider = await tx.mediaProvider.findUnique({
    where: { id: source.providerId },
  });
  return {
    ...source,
    isPublic:
      publicPolicy.safeParse(source.seedingPolicy).success &&
      publicPolicy.safeParse(provider?.seedingPolicy).success,
  };
}

async function replacementStarted(
  context: MediaAutomationContext,
  tx: Prisma.TransactionClient,
  old: AcquisitionAttempt,
  { successorId, signal }: { successorId: string; signal: AbortSignal },
) {
  const epoch = old.recoveryEpoch;
  const successor = await tx.acquisitionAttempt.findUniqueOrThrow({
    where: { id: successorId },
    include: { torrent: true, transferRecovery: true },
  });
  const transfer = successor.torrent;
  if (
    transfer === null ||
    transfer.id === old.torrentId ||
    !transfer.owned ||
    transfer.ownershipEpoch !== epoch ||
    successor.recoveryEpoch !== epoch ||
    successor.edition !== old.edition ||
    successor.mediaIds.length !== old.mediaIds.length ||
    !successor.mediaIds.every((id) => old.mediaIds.includes(id)) ||
    successor.transferRecovery === null ||
    successor.transferRecovery.infoHash !== transfer.infoHash
  )
    return false;
  const health = TransferHealthSchema.parse(successor.transferRecovery.health);
  if (
    !["downloading", "validating", "imported", "completed"].includes(
      successor.state,
    ) ||
    (health.highWater === 0 && !health.replace)
  )
    return false;
  const replacement = await context.qbittorrent.observe(
    transfer.infoHash,
    signal,
  );
  return (
    replacement !== null &&
    ownedTorrent(context, replacement, successor) &&
    hasApplicationSeedingPolicy(replacement) &&
    (replacement.progress > 0 || health.replace)
  );
}
