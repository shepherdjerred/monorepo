import type { Prisma } from "#generated/prisma/client.ts";
import type { PublicationAssetSnapshot } from "#shared/publication-proof/intent.ts";
import type { PublicationAuthorityReference } from "#shared/publication-proof/references.ts";
import { resolvePublicationTransitionAuthority } from "./authority.ts";
import {
  loadHistoricalPublicationIntent,
  outcomeAssetParticipantWhere,
} from "./store.ts";

/** Ordinary acquisitions need no historical native grant; only actual matching receipts are linked. */
export async function findPublicationOriginalGrant(
  tx: Prisma.TransactionClient,
  input: {
    asset: PublicationAssetSnapshot;
    libraryKind: "movies" | "tv";
  },
): Promise<PublicationAuthorityReference | null> {
  const transitions = await tx.mediaPublicationTransition.findMany({
    where: {
      birthEpoch: input.asset.ownershipEpoch,
      OR: outcomeAssetParticipantWhere(input.asset),
    },
    orderBy: { id: "asc" },
    take: 101,
  });
  if (transitions.length > 100)
    throw new Error("Publication transition lookup exceeds bound");
  const candidates = transitions.filter((row) => row.outcome !== null);
  if (candidates.length > 1)
    throw new Error("Publication transition grant is ambiguous");
  const transition = candidates[0];
  if (transition === undefined) return null;
  const parent = await loadHistoricalPublicationIntent(
    tx,
    transition.attemptId,
  );
  if (parent === null)
    throw new Error("Publication transition intent disappeared");
  const entry = parent.intent.entries.find(
    (item) =>
      item.entry.assetId === input.asset.id ||
      item.entry.previousAssetId === input.asset.id,
  );
  if (entry === undefined)
    throw new Error("Publication transition predecessor association changed");
  if (entry.originalGrant === null) return null;
  const authority = await resolvePublicationTransitionAuthority(tx, {
    transitionId: transition.id,
    assetId: input.asset.id,
  });
  const { originalGrant: _originalGrant, ...reference } = authority;
  return reference;
}
