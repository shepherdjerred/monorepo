import path from "node:path";
import { requireReplacementTracks } from "#automation/files/quality-guide/replacement.ts";
import { rejectStagedContentV1 } from "#automation/files/content-rejection.ts";
import { storedMeasuredRelease } from "#automation/files/quality-guide/guard.ts";
import { planEmbeddedStreamFacts } from "#automation/files/subtitle-lifecycle/embedded-facts.ts";
import type { AcquisitionAttempt } from "#generated/prisma/client.ts";
import type { MediaUpgradeAttemptV1 } from "#shared/acquisition/upgrade-overlap.ts";
import { safePath } from "#filesystem/operations-io.ts";
import { requireFileIdentity } from "#filesystem/verification.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import {
  consumeMediaUpgradeProofV1,
  readMediaUpgradeProofV1,
  readConsumedMediaUpgradeProofV1,
} from "#automation/publication/upgrade-overlap/store.ts";
import { assertMediaUpgradeProofCurrentV1 } from "#automation/publication/upgrade-overlap/plan.ts";
import { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { lockAcquisitionMedia } from "#infrastructure/acquisition-identity/locks.ts";
import { lockMovieCommand } from "#infrastructure/movie-editions/locks.ts";
import { lockRuntimeAuthority } from "#infrastructure/handoff/authority.ts";
import { hasMediaUpgradeExposureAbortV1 } from "#automation/publication/upgrade-overlap/cancellation.ts";
import {
  FileGuardError,
  type FileContext,
  type FilePlanEntry,
  type Transaction,
} from "#automation/files/types.ts";
import {
  hasUpgradeOverlap,
  plannedUpgradeAlias,
} from "#automation/files/paths/upgrade-overlap.ts";

async function verifyReplacementEntries(
  tx: Transaction,
  plan: readonly FilePlanEntry[],
  attempt: AcquisitionAttempt,
  options: {
    context: FileContext;
    budget: PublicationAuthorityReadBudget | undefined;
  },
) {
  for (const entry of plan) {
    if (entry.previousAssetId === null) continue;
    const facts = planEmbeddedStreamFacts(entry);
    await requireReplacementTracks(
      tx,
      {
        measured: storedMeasuredRelease(entry.properties),
        edition: attempt.edition,
        streams: facts?.streams ?? [],
        bitmapStreams: facts?.bitmapStreams,
      },
      async (error) => {
        // Commit the rejection in an independent transaction so throwing
        // MeasuredContentRejection does not roll back the attempt settlement.
        await options.context.db.$transaction((rejectTx) =>
          rejectStagedContentV1(rejectTx, attempt.id, error, options.budget),
        );
      },
    );
  }
}

export async function requireUpgradeOverlapProof(
  tx: Transaction,
  plan: readonly FilePlanEntry[],
  attempt: AcquisitionAttempt,
  options: {
    input: MediaUpgradeAttemptV1 | undefined;
    context: FileContext;
    phase: "prepare" | "publish";
    budget: PublicationAuthorityReadBudget | undefined;
  },
) {
  if (!hasUpgradeOverlap(plan)) return;
  await verifyReplacementEntries(tx, plan, attempt, options);
  const {
    input,
    context,
    phase,
    budget = new PublicationAuthorityReadBudget(),
  } = options;
  if (input === undefined)
    throw new FileGuardError("upgrade_overlap_verification_required");
  const scope = {
    attemptId: attempt.id,
    operationId: attempt.operationId,
    recoveryEpoch: attempt.recoveryEpoch,
    filePlanHash: identityHash(attempt.filePlan),
  };
  if (
    await hasMediaUpgradeExposureAbortV1(tx, scope, input.operationId, budget)
  )
    throw new FileGuardError("upgrade_exposure_aborted");
  const section = plan[0]?.libraryKind === "movies" ? "movie" : "show";
  const requireAccess = async (
    access: Awaited<ReturnType<FileContext["plexAccess"]>>,
  ) => {
    if (
      identityHash(await context.plexAccess(section)) !== identityHash(access)
    )
      throw new FileGuardError("upgrade_plex_access_changed");
  };
  const receipt =
    phase === "prepare"
      ? await consumeMediaUpgradeProofV1(
          tx,
          scope,
          async (proof) => {
            await requireAccess(proof.access);
            await assertMediaUpgradeProofCurrentV1(tx, input, proof, budget);
          },
          budget,
        )
      : await readConsumedMediaUpgradeProofV1(tx, scope, budget);
  if (receipt !== null) {
    await requireAccess(receipt.proof.access);
    return;
  }
  const prior =
    phase === "prepare"
      ? await readMediaUpgradeProofV1(tx, scope, budget)
      : null;
  throw new FileGuardError(
    prior === null
      ? "upgrade_overlap_verification_required"
      : "upgrade_overlap_verification_expired",
  );
}

/** Consume short-lived Plex evidence before hashing full files. The native
 * effect still rechecks runtime, path, profile and the retained proof. */
export async function admitUpgradePublication(
  context: FileContext,
  plan: readonly FilePlanEntry[],
  attempt: AcquisitionAttempt,
  {
    input,
    budget,
  }: { input: MediaUpgradeAttemptV1; budget: PublicationAuthorityReadBudget },
) {
  if (!hasUpgradeOverlap(plan)) return;
  await context.db.$transaction(async (tx) => {
    await (input.kind === "movie"
      ? lockMovieCommand(tx, input.scope)
      : lockAcquisitionMedia(tx, attempt.mediaIds));
    if (
      !(await context.enabled.acquisition()) ||
      !(await lockRuntimeAuthority(tx, attempt.recoveryEpoch))
    )
      throw new FileGuardError("acquisition_obsolete");
    const current = await tx.acquisitionAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    if (
      (current.coordinatorOperationId ?? current.operationId) !==
        input.operationId ||
      identityHash(current.filePlan) !== identityHash(attempt.filePlan)
    )
      throw new FileGuardError("acquisition_obsolete");
    await requireUpgradeOverlapProof(tx, plan, current, {
      input,
      context,
      phase: "prepare",
      budget,
    });
  });
}

/** The on-disk escape path must still name the exact verified replacement inode. */
export async function assertUpgradeAliasStillPlayable(
  context: FileContext,
  entry: FilePlanEntry,
) {
  if (entry.upgradeOverlap === undefined) return;
  const proof = context.contentProof;
  if (proof === undefined)
    throw new Error("Upgrade publication content proof missing");
  const roots = context.roots[entry.libraryKind];
  const staging = path.join(roots.control, `staging/${entry.operationId}`);
  const source =
    (await proof.digest(staging)) === null
      ? path.join(roots.library, entry.libraryPath)
      : staging;
  const alias = await safePath(
    roots.library,
    plannedUpgradeAlias(entry),
    false,
  );
  const expected = await proof.verifiedFile(source);
  if (expected.sha256 !== entry.checksum)
    throw new FileGuardError("upgrade_alias_changed");
  // Aliases stay outside the recorder's mutation graph. The exact staged
  // inode already provides the content proof.
  await requireFileIdentity(alias, { ...expected, target: alias });
}
