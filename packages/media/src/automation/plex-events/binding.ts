import type { PlexBinding, Prisma } from "#generated/prisma/client.ts";
import type { PlexAccess } from "#shared/plex-events/contract.ts";
import { findPlexBindingForMedia } from "#infrastructure/plex-binding/store.ts";

export type WatchBindingScope = {
  mediaId: string;
  access: PlexAccess;
  mediaIds: string[];
  assetIds: string[];
  quarantined: boolean;
};

export type WatchBinding = {
  binding: PlexBinding;
  quarantined: boolean;
  mediaIds: string[];
  assetId: string;
};

/** Discover physical asset coverage for watch observation before locking. */
export async function captureWatchBindingScope(
  tx: Prisma.TransactionClient,
  mediaId: string,
  access: PlexAccess,
): Promise<WatchBindingScope | null> {
  const coverage = await tx.assetCoverage.findMany({
    where: { mediaId, edition: "default", current: true },
    include: { asset: { include: { coverage: { where: { current: true } } } } },
  });
  if (coverage.length !== 1) return null;
  const selected = coverage[0];
  if (selected === undefined || !selected.asset.owned) return null;
  const state = selected.asset.state;
  if (state !== "published" && state !== "quarantined") return null;
  if (selected.asset.coverage.some((row) => row.edition !== "default"))
    return null;
  const mediaIds = selected.asset.coverage.map((row) => row.mediaId).sort();
  if (mediaIds.length === 0 || mediaIds.length > 10_000) return null;
  return {
    mediaId,
    access,
    mediaIds,
    assetIds: [selected.assetId],
    quarantined: state === "quarantined",
  };
}

/** Read the current PlexBinding for a previously captured watch scope. */
export async function readWatchBinding(
  tx: Prisma.TransactionClient,
  scope: WatchBindingScope,
): Promise<WatchBinding | null> {
  const assetId = scope.assetIds[0];
  if (assetId === undefined || scope.assetIds.length !== 1) return null;
  const [asset, binding] = await Promise.all([
    tx.libraryAsset.findUnique({
      where: { id: assetId },
      select: { owned: true, state: true },
    }),
    findPlexBindingForMedia(tx, scope.mediaId, scope.access.serverMachineId),
  ]);
  if (
    asset === null ||
    binding === null ||
    !asset.owned ||
    asset.state !== (scope.quarantined ? "quarantined" : "published") ||
    binding.sectionKey !== scope.access.sectionId ||
    (!scope.quarantined && binding.assetId !== assetId)
  )
    return null;
  return {
    binding,
    quarantined: scope.quarantined,
    mediaIds: scope.mediaIds,
    assetId,
  };
}
