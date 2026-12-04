import { FileOperations } from "#filesystem/operations.ts";
import { FileOperationConflict } from "#filesystem/operations-types.ts";
import { MovieStagingCheckpoint } from "#filesystem/operations/movie-staging.ts";
import {
  MediaUpgradeBatchV1Schema,
  type MediaUpgradeAttemptV1,
  type MediaUpgradeBatchResultV1,
  type MediaUpgradeBatchV1,
} from "#shared/acquisition/upgrade-overlap.ts";
import {
  assertMediaUpgradeCanonicalProofCurrentV1,
  readMediaUpgradePlanV1,
  UpgradeOverlapObsolete,
} from "#automation/publication/upgrade-overlap/plan.ts";
import {
  consumeMediaUpgradeCanonicalProofV1,
  readConsumedMediaUpgradeCanonicalProofV1,
  readMediaUpgradeExposureV1,
  readMediaUpgradeCanonicalProofV1,
  readMediaUpgradeProofV1,
  recordMediaUpgradeExposureV1,
} from "#automation/publication/upgrade-overlap/store.ts";
import { UPGRADE_OVERLAP_BATCH_SIZE } from "#automation/publication/upgrade-overlap/contract.ts";
import {
  publicationInvocation,
  requirePublicationExecution,
  type PublicationContext,
} from "#automation/publication-proof/invocation.ts";
import { publicationAuthorityGuard } from "#automation/publication-proof/authority.ts";
import { libraryFileInvocation } from "#automation/acquisition-management/files.ts";
import { fileMovieAccess } from "#automation/editions/access.ts";
import { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { lockAcquisitionMedia } from "#infrastructure/acquisition-identity/locks.ts";
import { lockMovieCommand } from "#infrastructure/movie-editions/locks.ts";
import { lockRuntimeAuthority } from "#infrastructure/handoff/authority.ts";
import { MovieChoiceProtection } from "#infrastructure/movie-editions/errors.ts";
import { requireMovieChoiceAccess } from "#infrastructure/movie-editions/access.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { prepareContentProof } from "#automation/files/content-proof.ts";
import { movieContentMeasurementsForInvocation } from "#automation/publication-proof/movie-content-measurements.ts";
import {
  FileGuardError,
  type FileContext,
  type FilePlanEntry,
  type Transaction,
} from "#automation/files/types.ts";
import { assertAcquisition } from "#automation/files/guards.ts";
import { assertPlanEdition } from "#automation/files/editions/acquisition.ts";
import { authorizeMovieFilesV4 } from "#automation/files/movie-editions/authority.ts";
import { importDescriptor } from "#automation/files/paths/import-descriptor.ts";
import { plannedUpgradeAlias } from "#automation/files/paths/upgrade-overlap.ts";
import { storedFilePath } from "#automation/files/paths/locations.ts";
import { recordMediaUpgradeAliasRetirementV1 } from "#automation/publication/upgrade-overlap/retirement.ts";
import { observePublicationPhysicalPath } from "#automation/publication-proof/participants.ts";
import {
  hasMediaUpgradeExposureAbortV1,
  recordMediaUpgradeExposureAbortV1,
} from "#automation/publication/upgrade-overlap/cancellation.ts";
import { retireCompensatedPackUpgrade } from "./pack-compensation.ts";

type ExposureAction = "exposed" | "aborted" | "retired";
type Plan = Awaited<ReturnType<typeof readMediaUpgradePlanV1>>;

export async function changeMediaUpgradeExposureV1<
  Action extends ExposureAction,
>(
  initial: FileContext,
  raw: MediaUpgradeBatchV1,
  action: Action,
): Promise<MediaUpgradeBatchResultV1<Action>> {
  try {
    const { batchIndex, ...input } = MediaUpgradeBatchV1Schema.parse(raw);
    const execution = requirePublicationExecution(
      initial.publicationExecution?.(),
    );
    const budget = new PublicationAuthorityReadBudget();
    const plan = await readMediaUpgradePlanV1(initial.db, input, budget);
    const batch = plan.entries.slice(
      batchIndex * UPGRADE_OVERLAP_BATCH_SIZE,
      (batchIndex + 1) * UPGRADE_OVERLAP_BATCH_SIZE,
    );
    const first = batch[0];
    if (first === undefined)
      throw new UpgradeOverlapObsolete("upgrade_batch_out_of_scope");
    const { libraryKind } = first;
    const base = publicationInvocation(initial, execution);
    const settled = {
      status: action,
      nextBatchIndex:
        (batchIndex + 1) * UPGRADE_OVERLAP_BATCH_SIZE < plan.entries.length
          ? batchIndex + 1
          : null,
    };
    if (
      await admitExposureAction(base, {
        action,
        input,
        plan,
        batchIndex,
        budget,
      })
    )
      return settled;
    const contentProof = await prepareExposureContent(base, batch, first, {
      action,
      movie: input.kind === "movie",
    });
    const attempt = await initial.db.acquisitionAttempt.findUniqueOrThrow({
      where: { id: plan.scope.attemptId },
    });
    const invocation = {
      ...base,
      contentProof,
      movieManagement: { execution, budget },
    };
    const context =
      input.kind === "movie"
        ? invocation
        : await libraryFileInvocation(
            invocation,
            attempt.identityEvidence,
            budget,
          );
    const movieAccess = await fileMovieAccess(context, attempt.mediaIds);
    await initial.db.$transaction(
      async (tx) => {
        let assertChoice: (() => void) | undefined;
        if (action === "exposed" && input.kind === "movie") {
          const authority = await authorizeMovieFilesV4(
            tx,
            context,
            movieInput(input),
            requireMovieChoiceAccess(movieAccess ?? {}),
          );
          assertChoice = () => {
            authority.freshness.assertActive();
          };
        } else if (input.kind === "movie") {
          await lockMovieCommand(tx, input.scope);
        } else {
          await lockAcquisitionMedia(tx, attempt.mediaIds);
        }
        const current = await readMediaUpgradePlanV1(tx, input, budget);
        if (identityHash(plan.scope) !== identityHash(current.scope))
          throw new UpgradeOverlapObsolete("upgrade_plan_changed");
        if (!(await lockRuntimeAuthority(tx, current.scope.recoveryEpoch)))
          throw new UpgradeOverlapObsolete("upgrade_runtime_changed");
        await authorizeExposure(tx, {
          action,
          context,
          plan: current,
          batchIndex,
          input,
          budget,
          check: async () => {
            if (!(await context.enabled.acquisition()))
              throw new FileGuardError("acquisition_disabled");
            if (input.kind !== "movie") {
              const choice = await assertAcquisition(tx, attempt.id, {
                serverMachineId: context.serverMachineId,
                movieAccess,
                libraryManagement: context.libraryManagement,
              });
              assertChoice = () => {
                choice?.assertActive();
              };
              assertChoice();
              await assertPlanEdition(tx, attempt, current.entries);
            }
          },
        });
        const assertStorage = await publicationAuthorityGuard(tx, context, {
          libraryKind,
          recoveryEpoch: current.scope.recoveryEpoch,
        });
        const assertActive = () => {
          assertStorage();
          assertChoice?.();
        };
        const files = new FileOperations(context.roots[libraryKind], {
          contentProof,
          authorize: () => {
            assertActive();
            return Promise.resolve();
          },
          beforeEffect: assertActive,
          checkpoint: context.checkpoint,
          ...(context.verifyPlexExclusion === undefined
            ? {}
            : { verifyPlexExclusion: context.verifyPlexExclusion }),
        });
        for (const entry of batch) {
          await applyExposureAction(files, entry, action);
          assertActive();
        }
        if (action === "exposed")
          await recordMediaUpgradeExposureV1(tx, {
            schemaVersion: 1,
            ...current.scope,
            batchIndex,
            entries: batch.map((entry) => ({
              entryOperationId: entry.operationId,
              assetId: entry.assetId,
              candidatePath: storedFilePath(
                context,
                libraryKind,
                "library",
                plannedUpgradeAlias(entry),
              ),
              predecessorPath:
                entry.upgradeOverlap === undefined
                  ? null
                  : storedFilePath(
                      context,
                      libraryKind,
                      "library",
                      entry.libraryPath,
                    ),
            })),
          });
        if (action === "retired") {
          const entries = [];
          for (const entry of batch)
            entries.push(await retiredAliasState(context, entry));
          await recordMediaUpgradeAliasRetirementV1(tx, {
            schemaVersion: 1,
            ...current.scope,
            batchIndex,
            entries,
          });
        }
        assertActive();
      },
      { timeout: 30_000, maxWait: 30_000 },
    );
    return settled;
  } catch (error) {
    if (error instanceof MovieStagingCheckpoint)
      return {
        status: "protected",
        // Older Workflow workers already wait on this reason.
        reason: "upgrade_publication_reconciliation_pending",
        checkpointed: true,
      };
    if (error instanceof UpgradeOverlapObsolete)
      return { status: "obsolete", reason: error.message };
    if (error instanceof FileOperationConflict)
      return { status: "protected", reason: "upgrade_exposure_file_conflict" };
    if (error instanceof FileGuardError)
      return { status: "protected", reason: error.reason };
    if (error instanceof MovieChoiceProtection)
      return { status: "protected", reason: error.code };
    throw error;
  }
}

async function prepareExposureContent(
  context: PublicationContext,
  batch: readonly FilePlanEntry[],
  first: FilePlanEntry,
  { action, movie }: { action: ExposureAction; movie: boolean },
) {
  const { libraryKind } = first;
  const proof = await prepareContentProof(
    context,
    batch.flatMap((entry) => [
      action === "retired"
        ? { libraryKind, root: "library" as const, path: entry.libraryPath }
        : {
            libraryKind,
            root: "control" as const,
            path: `staging/${entry.operationId}`,
          },
      {
        libraryKind,
        root: "library" as const,
        path: plannedUpgradeAlias(entry),
      },
    ]),
    movie && action !== "aborted"
      ? movieContentMeasurementsForInvocation(context, first.operationId)
      : undefined,
  );
  if (proof.contentProof === undefined)
    throw new Error("Upgrade exposure content proof missing");
  return proof.contentProof;
}

async function admitExposureAction(
  context: PublicationContext,
  {
    action,
    input,
    plan,
    batchIndex,
    budget,
  }: {
    action: ExposureAction;
    input: MediaUpgradeAttemptV1;
    plan: Plan;
    batchIndex: number;
    budget: PublicationAuthorityReadBudget;
  },
) {
  if (action === "retired")
    await admitCanonicalRetirement(context, input, plan, budget);
  if (action !== "aborted") return false;
  if (
    input.kind === "series-pack" &&
    plan.attemptState === "obsolete" &&
    (await retireCompensatedPackUpgrade(context, input, batchIndex, budget))
  )
    return true;
  await admitExposureAbort(context, input, plan, budget);
  return false;
}

async function retiredAliasState(context: FileContext, entry: FilePlanEntry) {
  const read = (path: string) =>
    observePublicationPhysicalPath(context, {
      libraryKind: entry.libraryKind,
      root: "library",
      path,
    });
  const canonical = await read(entry.libraryPath);
  const alias = await read(plannedUpgradeAlias(entry));
  if (canonical.state !== "present" || alias.state !== "absent")
    throw new FileGuardError("upgrade_alias_retirement_changed");
  return {
    entryOperationId: entry.operationId,
    assetId: entry.assetId,
    canonical,
    alias,
  };
}

async function applyExposureAction(
  files: FileOperations,
  entry: FilePlanEntry,
  action: ExposureAction,
) {
  if (entry.previousAssetId !== null && entry.upgradeOverlap === undefined)
    throw new FileGuardError("upgrade_plan_mixes_publication_modes");
  const descriptor = importDescriptor(entry);
  const alias = plannedUpgradeAlias(entry);
  if (action === "exposed") await files.exposeStagedImport(descriptor, alias);
  else if (action === "aborted")
    await files.abortStagedImportExposure(descriptor, alias);
  else await files.retireStagedImportExposure(descriptor, alias);
}

function movieInput(input: Extract<MediaUpgradeAttemptV1, { kind: "movie" }>) {
  const { kind: _kind, ...attempt } = input;
  return attempt;
}

async function authorizeExposure(
  tx: Transaction,
  {
    action,
    context,
    plan,
    batchIndex,
    check,
    input,
    budget,
  }: {
    action: ExposureAction;
    context: FileContext;
    plan: Plan;
    batchIndex: number;
    check: () => Promise<void>;
    input: MediaUpgradeAttemptV1;
    budget: PublicationAuthorityReadBudget;
  },
) {
  if (action === "retired") {
    const receipt = await readConsumedMediaUpgradeCanonicalProofV1(
      tx,
      plan.scope,
      budget,
    );
    if (receipt === null)
      throw new FileGuardError("upgrade_canonical_verification_required");
    if (
      identityHash(await context.plexAccess(plan.sectionType)) !==
      identityHash(receipt.proof.access)
    )
      throw new FileGuardError("upgrade_plex_access_changed");
    await assertMediaUpgradeCanonicalProofCurrentV1(
      tx,
      input,
      receipt.proof,
      budget,
    );
    return;
  }
  if (action === "aborted") {
    if (
      !(await hasMediaUpgradeExposureAbortV1(
        tx,
        plan.scope,
        input.operationId,
        budget,
      ))
    )
      throw new FileGuardError("upgrade_exposure_abort_unconfirmed");
    return;
  }
  if (
    await hasMediaUpgradeExposureAbortV1(
      tx,
      plan.scope,
      input.operationId,
      budget,
    )
  )
    throw new UpgradeOverlapObsolete("upgrade_exposure_aborted");
  if (plan.attemptState !== "validating")
    throw new UpgradeOverlapObsolete("acquisition_obsolete");
  if (
    batchIndex > 0 &&
    (await readMediaUpgradeExposureV1(
      tx,
      plan.scope,
      batchIndex - 1,
      budget,
    )) === null
  )
    throw new UpgradeOverlapObsolete("upgrade_exposure_prefix_missing");
  await check();
}

async function admitExposureAbort(
  context: FileContext,
  input: MediaUpgradeAttemptV1,
  plan: Plan,
  budget: PublicationAuthorityReadBudget,
) {
  await context.db.$transaction(async (tx) => {
    await lockUpgradeRuntime(tx, input, plan);
    const current = await readMediaUpgradePlanV1(tx, input, budget);
    // A verification may have committed while its response was lost. Once
    // observed, only publication recovery may decide when to remove the alias.
    if (
      current.attemptState !== "validating" ||
      (await readMediaUpgradeProofV1(tx, current.scope, budget)) !== null
    )
      throw new FileGuardError("upgrade_exposure_verified");
    await recordMediaUpgradeExposureAbortV1(
      tx,
      current.scope,
      input.operationId,
    );
  });
}

async function admitCanonicalRetirement(
  context: FileContext,
  input: MediaUpgradeAttemptV1,
  plan: Plan,
  budget: PublicationAuthorityReadBudget,
) {
  await context.db.$transaction(async (tx) => {
    await lockUpgradeRuntime(tx, input, plan);
    const receipt = await consumeMediaUpgradeCanonicalProofV1(
      tx,
      plan.scope,
      (proof) =>
        assertMediaUpgradeCanonicalProofCurrentV1(tx, input, proof, budget),
      budget,
    );
    if (receipt === null) {
      const previous = await readMediaUpgradeCanonicalProofV1(
        tx,
        plan.scope,
        budget,
      );
      throw new FileGuardError(
        previous === null
          ? "upgrade_canonical_verification_required"
          : "upgrade_canonical_verification_expired",
      );
    }
  });
}

async function lockUpgradeRuntime(
  tx: Transaction,
  input: MediaUpgradeAttemptV1,
  plan: Plan,
) {
  if (input.kind === "movie") await lockMovieCommand(tx, input.scope);
  else
    await lockAcquisitionMedia(
      tx,
      plan.scopes.map((scope) => scope.mediaId),
    );
  if (!(await lockRuntimeAuthority(tx, plan.scope.recoveryEpoch)))
    throw new UpgradeOverlapObsolete("upgrade_runtime_changed");
}
