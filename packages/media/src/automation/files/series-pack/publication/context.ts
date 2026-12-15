import type { FileContext, FilePlanEntry } from "#automation/files/types.ts";
import { FileGuardError, FilePlanSchema } from "#automation/files/types.ts";
import { FileOperations } from "#filesystem/operations.ts";
import { libraryFileInvocation } from "#automation/acquisition-management/files.ts";
import {
  publicationInvocation,
  requirePublicationExecution,
  type PublicationContext,
} from "#automation/publication-proof/invocation.ts";
import {
  preparePublicationStores,
  publicationRecording,
} from "#automation/publication-proof/recording.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { loadSeriesPackStagingSealV1 } from "#infrastructure/acquisition-identity/series-pack/staging/seal.ts";
import {
  SERIES_PACK_PUBLICATION_BATCH_SIZE_V1,
  SeriesPackPublicationScopeV1Schema,
  type SeriesPackPublicationInputV1,
  type SeriesPackPublicationIntentRefV3,
} from "#shared/acquisition/series-pack-publication-v1.ts";
import { reserveSeriesPackPublicationSqlV1 } from "./sql-budget.ts";

/** The SDK execution and original allowance are supplied by the actual pre-lazy-load Activity boundary. */
export async function seriesPackPublicationContextV1(
  initial: FileContext,
  input: Omit<SeriesPackPublicationInputV1, "batchIndex">,
  budget: PublicationAuthorityReadBudget,
) {
  const execution = requirePublicationExecution(
    initial.publicationExecution?.(),
  );
  const staging = await loadSeriesPackStagingSealV1(
    initial.db,
    input.attemptId,
    budget,
  );
  const attempt = await initial.db.acquisitionAttempt.findUniqueOrThrow({
    where: { id: input.attemptId },
  });
  budget.consume(1);
  if (
    staging?.seal.operationId !== input.operationId ||
    attempt.coordinatorOperationId !== input.operationId
  )
    throw new FileGuardError("acquisition_obsolete");
  const plan = FilePlanSchema.parse(attempt.filePlan);
  const filePlanHash = identityHash(attempt.filePlan);
  if (
    filePlanHash !== staging.seal.filePlanHash ||
    plan.some((entry) => entry.libraryKind !== "tv")
  )
    throw new FileGuardError("series_pack_publication_scope_changed");
  const scope = SeriesPackPublicationScopeV1Schema.parse({
    schemaVersion: 1,
    transitionId: attempt.id,
    attemptId: attempt.id,
    operationId: input.operationId,
    attemptOperationId: attempt.operationId,
    birthEpoch: attempt.recoveryEpoch,
    stagingSeal: {
      operationId: staging.operationId,
      sealHash: staging.sealHash,
    },
    identityHash: staging.seal.scope.identityHash,
    observationHash: staging.seal.scope.observationHash,
    generationsHash: staging.seal.scope.generationsHash,
    filePlanHash,
    mediaIds: [...attempt.mediaIds].sort(),
    entryOperationIds: plan.map((entry) => entry.operationId),
  });
  const context = await libraryFileInvocation(
    publicationInvocation(initial, execution),
    attempt.identityEvidence,
    budget,
  );
  return { context, attempt, plan, scope, budget, staging };
}

export function seriesPackPublicationEntriesV1(
  plan: Awaited<ReturnType<typeof seriesPackPublicationContextV1>>["plan"],
  index: number,
) {
  const entries = plan.slice(
    index * SERIES_PACK_PUBLICATION_BATCH_SIZE_V1,
    (index + 1) * SERIES_PACK_PUBLICATION_BATCH_SIZE_V1,
  );
  if (entries.length === 0)
    throw new FileGuardError("series_pack_publication_batch_missing");
  return entries;
}

export function createSeriesPackReadOnlyFilesV1(context: PublicationContext) {
  return new FileOperations(context.roots.tv, {
    ...(context.contentProof === undefined
      ? {}
      : { contentProof: context.contentProof }),
    authorize: () => Promise.resolve(),
    ...(context.verifyPlexExclusion === undefined
      ? {}
      : { verifyPlexExclusion: context.verifyPlexExclusion }),
  });
}

export async function prepareSeriesPackBatchRecordingV1(
  context: PublicationContext,
  input: {
    reference: SeriesPackPublicationIntentRefV3;
    plan: readonly FilePlanEntry[];
    budget: PublicationAuthorityReadBudget;
    phase: "inverse" | "physical";
    identity: unknown;
    batchIndex: number;
    inverse?: { continuationId: string | null };
  },
) {
  reserveSeriesPackPublicationSqlV1(input.budget, input.phase, {
    identity: input.identity,
    batches: input.reference.intent.seriesPackPublication.preparations.length,
    batchIndex: input.batchIndex,
  });
  const stores = await preparePublicationStores(context, {
    transitionId: input.reference.transitionId,
    plan: input.plan,
  });
  const recording = publicationRecording(
    context,
    input.reference,
    stores,
    input.inverse === undefined ? undefined : { inverse: input.inverse },
  );
  return { stores, recording };
}
