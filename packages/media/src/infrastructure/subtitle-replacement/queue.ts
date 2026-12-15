import type { Prisma } from "#generated/prisma/client.ts";
import { queueOperation } from "#automation/store.ts";

export async function createPreparedSubtitleReplacement(
  tx: Prisma.TransactionClient,
  input: {
    id: string;
    ownerId: string;
    assetId: string;
    oldSubtitleId: string;
    candidateSubtitleId: string;
    recoveryEpoch: number;
    runtimeVersion: number;
    snapshot: Prisma.InputJsonObject;
    snapshotHash: string;
    payload: Prisma.InputJsonObject;
    timestamps?: Date;
  },
) {
  const row = await tx.subtitleReplacement.create({
    data: {
      id: input.id,
      ownerId: input.ownerId,
      assetId: input.assetId,
      oldSubtitleId: input.oldSubtitleId,
      candidateSubtitleId: input.candidateSubtitleId,
      recoveryEpoch: input.recoveryEpoch,
      runtimeVersion: input.runtimeVersion,
      snapshot: input.snapshot,
      snapshotHash: input.snapshotHash,
      importOperationId: `subtitle-replace-${input.id}`,
      rollbackOperationId: `subtitle-revert-${input.id}`,
    },
  });
  const operationId = await queueOperation(tx, {
    key: `subtitle-replacement-prepare:${input.id}`,
    kind: "prepare_subtitle_replacement",
    targetId: input.id,
    userId: input.ownerId,
    ...(input.timestamps === undefined
      ? {}
      : { createdAt: input.timestamps, availableAt: input.timestamps }),
    payload: input.payload,
  });
  await tx.subtitleReplacement.update({
    where: { id: input.id },
    data: { coordinatorOperationId: operationId },
  });
  return {
    subtitleReplacementId: input.id,
    operationId,
    status: "queued" as const,
    version: row.version,
  };
}
