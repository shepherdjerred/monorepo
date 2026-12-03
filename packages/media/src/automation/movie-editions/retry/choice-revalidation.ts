import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import type { selectMovieRetryV4 } from "#infrastructure/movie-editions/lifecycle/retry/retry-selection.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import type { MovieEditionScope } from "#shared/movie-editions/registry.ts";

type Selection = Awaited<ReturnType<typeof selectMovieRetryV4>>;

const RetryResult = z.object({
  movieRetryRenewalV2: z.unknown().optional(),
});

/** Only the original failed automatic command can earn one extra queue key. */
export async function readChoiceRejectedPreparedMovieRetry(
  tx: Prisma.TransactionClient,
  input: { baseKey: string; scope: MovieEditionScope; selection: Selection },
  budget: PublicationAuthorityReadBudget,
) {
  const { baseKey, scope, selection } = input;
  if (
    selection.kind !== "continuation" ||
    selection.capture.mode !== "automatic" ||
    selection.capture.continuation.phase !== "prepared"
  )
    return null;

  const kind = "reconcile_movie_edition_v4";
  const failed = await tx.operation.findUnique({
    where: {
      idempotencyKey: baseKey,
      kind,
      targetId: scope.mediaId,
      status: "reconciling",
      result: { path: ["reason"], equals: "movie_retry_choice_changed" },
    },
    select: { id: true, payload: true, result: true },
  });
  if (failed === null) return null;
  budget.consume(1);
  if (RetryResult.parse(failed.result).movieRetryRenewalV2 !== undefined)
    return null;
  const expectedPayload = {
    schemaVersion: 4,
    operationId: failed.id,
    kind,
    recoveryEpoch: selection.capture.recoveryEpoch,
    scope,
    mediaId: scope.mediaId,
    generation: selection.capture.generation,
    movieRetryV2: selection.capture,
  };
  return identityHash(failed.payload) === identityHash(expectedPayload)
    ? failed.id
    : null;
}
