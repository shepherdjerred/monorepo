import type { MediaAutomationContext } from "#automation/context.ts";
import { findPlexBindingsForMediaIds } from "#infrastructure/plex-binding/store.ts";

type Receipt = {
  mediaIds: string[];
  assets: { assetId: string; assetVersion: number; checksum: string }[];
};

export function publicationMatchesReceipt(
  coverages: {
    assetId: string;
    asset: { version: number; checksum: string | null };
  }[],
  receipt: Receipt | undefined,
): boolean {
  return (
    receipt === undefined ||
    (coverages.length === receipt.mediaIds.length &&
      coverages.every((coverage) =>
        receipt.assets.some(
          (asset) =>
            asset.assetId === coverage.assetId &&
            asset.assetVersion === coverage.asset.version &&
            asset.checksum === coverage.asset.checksum,
        ),
      ))
  );
}

/** True when every leaf in the attempt is already verified available in Plex for its epoch. */
export async function isAcquisitionAlreadyPublished(
  context: MediaAutomationContext,
  attempt: { mediaIds: string[]; recoveryEpoch: number },
): Promise<boolean> {
  if (attempt.mediaIds.length === 0) return false;
  const coverages = await context.db.assetCoverage.findMany({
    where: {
      mediaId: { in: attempt.mediaIds },
      current: true,
      edition: "default",
    },
    include: {
      asset: {
        select: {
          id: true,
          owned: true,
          state: true,
          ownershipEpoch: true,
          plexPublishedAt: true,
        },
      },
      media: { select: { id: true, availability: true } },
    },
  });
  if (coverages.length !== attempt.mediaIds.length) return false;
  if (
    coverages.some(
      (coverage) =>
        coverage.media.availability !== "available" ||
        !coverage.asset.owned ||
        coverage.asset.state !== "published" ||
        coverage.asset.ownershipEpoch !== attempt.recoveryEpoch ||
        coverage.asset.plexPublishedAt === null,
    )
  )
    return false;
  const bindings = await findPlexBindingsForMediaIds(
    context.db,
    attempt.mediaIds,
    context.serverMachineId,
  );
  const bindingByMedia = new Map(
    bindings.map((binding) => [binding.mediaId, binding]),
  );
  return coverages.every(
    (coverage) =>
      bindingByMedia.get(coverage.mediaId)?.assetId === coverage.assetId,
  );
}
