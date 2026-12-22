import type { Prisma } from "#generated/prisma/client.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { currentSubtitleWork } from "#automation/subtitles/authority.ts";
import { FileGuardError } from "#automation/files/types.ts";

export async function maintenanceScopeV1(
  context: MediaAutomationContext,
  assetId: string,
) {
  const asset = await context.db.libraryAsset.findUniqueOrThrow({
    where: { id: assetId },
    include: {
      coverage: { where: { current: true }, take: 2, include: { media: true } },
    },
  });
  if (asset.coverage.length !== 1 || asset.coverage[0] === undefined)
    throw new FileGuardError("subtitle_coverage_requires_review");
  return { mediaId: asset.coverage[0].mediaId };
}
export async function maintenanceWorkV1(
  tx: Prisma.TransactionClient,
  input: {
    assetId: string;
    epoch: number;
    resolved: Awaited<ReturnType<typeof maintenanceScopeV1>>;
  },
) {
  if (
    (await tx.subtitleAsset.count({ where: { assetId: input.assetId } })) > 100
  )
    throw new FileGuardError(
      "subtitle_inventory_requires_bounded_reconciliation",
    );
  return currentSubtitleWork(tx, input.assetId, input.epoch);
}
