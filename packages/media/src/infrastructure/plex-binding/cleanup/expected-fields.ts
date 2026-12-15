import type {
  Operation,
  Prisma,
  UpgradeCleanup,
} from "#generated/prisma/client.ts";
import { videoSubtitleWhere } from "#automation/files/subtitle-lifecycle/ownership.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import type { UpgradeCleanupPlan } from "#shared/native-recovery/archive-plan.ts";

export async function loadUpgradeCleanupAssets(
  tx: Prisma.TransactionClient,
  cleanup: Pick<UpgradeCleanup, "assetId" | "successorAssetId">,
) {
  const asset = await tx.libraryAsset.findUniqueOrThrow({
    where: { id: cleanup.assetId },
    include: {
      coverage: { include: { media: true }, orderBy: { mediaId: "asc" } },
      subtitles: { where: videoSubtitleWhere, orderBy: { id: "asc" } },
    },
  });
  const successor = await tx.libraryAsset.findUniqueOrThrow({
    where: { id: cleanup.successorAssetId },
  });
  return { asset, successor };
}

export function upgradeCleanupExpectedHeader(input: {
  operation: Pick<Operation, "id" | "payload">;
  cleanup: Pick<
    UpgradeCleanup,
    "id" | "recoveryEpoch" | "version" | "expiresAt" | "manifest"
  >;
  assetId: string;
  successorAssetId: string;
  attempt: { id: string; operationId: string; filePlan: unknown };
  plan: UpgradeCleanupPlan;
}) {
  const { operation, cleanup, assetId, successorAssetId, attempt, plan } =
    input;
  return {
    operationId: operation.id,
    cleanupId: cleanup.id,
    commandHash: identityHash(operation.payload),
    recoveryEpoch: cleanup.recoveryEpoch,
    cleanup: {
      version: cleanup.version,
      assetId,
      successorAssetId,
      expiresAt: cleanup.expiresAt.toISOString(),
      manifestHash:
        cleanup.manifest === null ? null : identityHash(cleanup.manifest),
    },
    publication: {
      attemptId: attempt.id,
      operationId: attempt.operationId,
      filePlanHash: identityHash(attempt.filePlan),
    },
    plan,
    descriptorHash: identityHash(plan),
  };
}
