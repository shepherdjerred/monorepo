import type { PublicationContext } from "#automation/publication-proof/invocation.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { FileGuardError } from "#automation/files/types.ts";
import { retireCompensatedUpgradeAliases } from "#automation/publication-proof/compensated-alias.ts";
import { authorizeSeriesPackInverseV1 } from "#automation/files/series-pack/publication/inverse-current.ts";
import { loadSeriesPackPublicationRecordV1 } from "#infrastructure/acquisition-identity/series-pack/publication/store.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import type { MediaUpgradeAttemptV1 } from "#shared/acquisition/upgrade-overlap.ts";

/** The verified, settled inverse owns cleanup now, in the same four-member batches as exposure. */
export async function retireCompensatedPackUpgrade(
  context: PublicationContext,
  input: Pick<MediaUpgradeAttemptV1, "attemptId" | "operationId">,
  batchIndex: number,
  budget: PublicationAuthorityReadBudget,
): Promise<boolean> {
  const saved = await loadSeriesPackPublicationRecordV1(
    context.db,
    input.attemptId,
    budget,
  );
  if (saved?.outcome?.kind !== "compensated") return false;
  if (saved.attempt.coordinatorOperationId !== input.operationId)
    throw new FileGuardError("acquisition_obsolete");
  const expected = identityHash(saved.outcome);
  await retireCompensatedUpgradeAliases(
    context,
    saved.reference,
    saved.outcome.entries,
    {
      batchIndex,
      authorize: async (tx, measured) => {
        const authority = await authorizeSeriesPackInverseV1(
          tx,
          measured,
          saved.reference,
        );
        const current = await tx.mediaPublicationTransition.findUniqueOrThrow({
          where: { id: saved.reference.transitionId },
          select: { outcomeHash: true },
        });
        if (current.outcomeHash !== expected)
          throw new FileGuardError("publication_compensation_obsolete");
        return authority.assertActive;
      },
    },
  );
  return true;
}
