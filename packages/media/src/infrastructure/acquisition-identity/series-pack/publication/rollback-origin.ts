import type { Prisma } from "#generated/prisma/client.ts";
import type { PublicationAssetSnapshot } from "#shared/publication-proof/intent.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";

export type SeriesPackOriginGroup = {
  assetId: string;
  assetVersion: number;
  checksum: string;
  canonicalPath: string;
  sizeBytes: string;
  ownershipEpoch: number;
  canonicalRootId: string;
  coverage: readonly { mediaId: string; edition: string }[];
};

/** Library handoff receipts have been removed; no handoff rollback origins exist. */
export function loadSeriesPackLibraryRollbackOriginsV1(
  _tx: Prisma.TransactionClient,
  _input: { identity: unknown; epoch: number },
): Promise<Map<string, PublicationAssetSnapshot> | null> {
  return Promise.resolve(null);
}

export function assertSeriesPackLibraryPredecessorV1(
  original: PublicationAssetSnapshot,
  predecessor: PublicationAssetSnapshot | null,
) {
  if (
    predecessor?.id !== original.id ||
    predecessor.version !== original.version ||
    predecessor.checksum !== original.checksum ||
    predecessor.path !== original.path ||
    predecessor.sizeBytes !== original.sizeBytes ||
    predecessor.ownershipEpoch !== original.ownershipEpoch ||
    predecessor.editionRootId !== original.editionRootId ||
    identityHash(predecessor.coverage) !== identityHash(original.coverage)
  )
    throw new PlexBindingProtection("ownership_changed");
}

export async function seriesPackLibraryRollbackOriginsV1(
  tx: Prisma.TransactionClient,
  input: { identity: unknown; epoch: number },
): Promise<
  | ((
      group: SeriesPackOriginGroup,
      predecessor: PublicationAssetSnapshot | null,
    ) => boolean)
  | null
> {
  const originals = await loadSeriesPackLibraryRollbackOriginsV1(tx, input);
  if (originals === null) return null;
  return (
    group: SeriesPackOriginGroup,
    predecessor: PublicationAssetSnapshot | null,
  ) => {
    const original = originals.get(group.assetId);
    if (original === undefined) return false;
    assertSeriesPackLibraryPredecessorV1(original, predecessor);
    return true;
  };
}
