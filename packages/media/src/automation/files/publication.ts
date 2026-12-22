import { storedFilePath } from "./paths/locations.ts";
import { readAssetVariantMetadata } from "#automation/variants/file-metadata.ts";
import {
  ownedSubtitleSidecars,
  advanceSubtitleBindings,
} from "./subtitle-lifecycle/ownership.ts";
import { z } from "zod";
import { mirrorDefaultAvailability } from "#infrastructure/editions/availability.ts";
import {
  defaultPhysicalRoot,
  assertDefaultPhysicalAsset,
} from "#infrastructure/runtime/default-edition.ts";
import { Prisma } from "#generated/prisma/client.ts";
import {
  FileGuardError,
  FilePlanSchema,
  GenerationsSchema,
  type FileContext,
  type Transaction,
  type FilePlanEntry,
} from "./types.ts";
import { assertAcquisition } from "./guards.ts";
import { lockAcquisitionMedia } from "#infrastructure/acquisition-identity/locks.ts";
import { recoverObsoletePublication } from "./recovery.ts";
import { commitEmbedded } from "./embedded.ts";
import { resumeCommittedPublication } from "./committed-publication.ts";
import { prepareRecordedPublicationProof } from "#automation/publication-proof/embedded.ts";
import {
  publicationInvocation,
  requirePublicationExecution,
} from "#automation/publication-proof/invocation.ts";
import { producePublication } from "#automation/publication-proof/producer.ts";
import { loadPublicationIntent } from "#infrastructure/publication-proof/store.ts";
import { compensateRecordedPublication } from "#automation/publication-proof/local-compensation.ts";
import { snapshotHash } from "#shared/encoding/hash.ts";
import { nativeJson } from "#shared/encoding/json.ts";
import { assertPlanEdition } from "./editions/acquisition.ts";
import { libraryFileInvocation } from "#automation/acquisition-management/files.ts";
import { admitUpgradePublication } from "#automation/files/upgrade-overlap/promotion.ts";
import {
  assertMeasuredUpgrade,
  assertProfile,
  storedMeasuredRelease,
} from "./quality-guide/guard.ts";
import {
  seriesPackPublicationPhase,
  type SeriesPackPublicationOptions,
} from "./series-pack/protocol.ts";

export async function promote(
  initialContext: FileContext,
  attemptId: string,
  options?: SeriesPackPublicationOptions,
): Promise<void> {
  const execution = initialContext.publicationExecution?.();
  execution?.signal.throwIfAborted();
  if (
    await resumeCommittedPublication({
      context: initialContext,
      attemptId,
      managedOnly: true,
      ...(execution === undefined ? {} : { execution }),
    })
  )
    return;
  if (!(await initialContext.enabled.acquisition()))
    throw new FileGuardError("acquisition_disabled");
  if (
    await resumeCommittedPublication({
      context: initialContext,
      attemptId,
      ...(execution === undefined ? {} : { execution }),
    })
  )
    return;
  const attempt = await initialContext.db.acquisitionAttempt.findUniqueOrThrow({
    where: { id: attemptId },
  });
  const phase = seriesPackPublicationPhase(attempt, options);
  const rawFilePlanHash = snapshotHash(nativeJson(attempt.filePlan));
  const plan = FilePlanSchema.parse(attempt.filePlan);
  const upgradeAttempt = {
    kind:
      phase === undefined ? ("ordinary" as const) : ("series-pack" as const),
    attemptId,
    operationId: attempt.coordinatorOperationId ?? attempt.operationId,
  };
  await admitUpgradePublication(initialContext, plan, attempt, {
    input: upgradeAttempt,
  });
  const context = await prepareRecordedPublicationProof(
    await libraryFileInvocation(
      publicationInvocation(
        initialContext,
        requirePublicationExecution(execution),
      ),
      attempt.identityEvidence,
    ),
    plan,
    attemptId,
  );
  try {
    await producePublication({
      context,
      attempt,
      plan,
      rawFilePlanHash,
      upgradeAttempt,
      ...(phase === undefined ? {} : { phase }),
      authorizePlan: async (tx, current) => {
        await context.checkpoint("publication-authorization");
        if (!(await context.enabled.acquisition()))
          throw new FileGuardError("acquisition_disabled");
        await assertAcquisition(tx, attemptId, {
          serverMachineId: context.serverMachineId,
          libraryManagement: context.libraryManagement,
        });
        await assertPlanEdition(tx, current, plan);
        return () => {
          context.execution.signal.throwIfAborted();
        };
      },
      authorizeEntry: async (tx, current, entry) => {
        await context.checkpoint("publication-authorization");
        if (!(await context.enabled.acquisition()))
          throw new FileGuardError("acquisition_disabled");
        await assertProfile(
          tx,
          entry,
          GenerationsSchema.parse(current.generations),
        );
        await assertPrevious(tx, entry, current.recoveryEpoch);
        await assertMeasuredUpgrade(
          tx,
          storedMeasuredRelease(entry.properties),
          entry.mediaIds,
          entry.assetId,
        );
      },
      commit: async (tx, entry) => {
        await commitPublication({
          tx,
          entry,
          context,
          torrentId: attempt.torrentId,
          recoveryEpoch: attempt.recoveryEpoch,
        });
        await commitEmbedded({
          context,
          tx,
          entry,
          recoveryEpoch: attempt.recoveryEpoch,
        });
      },
    });
  } catch (error) {
    if (
      !(error instanceof FileGuardError) ||
      !error.reason.includes("obsolete")
    )
      throw error;
    if (await compensateRecordedPublication(context, attemptId, plan))
      throw error;
    await context.db.$transaction(
      async (tx) => {
        await lockAcquisitionMedia(tx, attempt.mediaIds);
        if ((await loadPublicationIntent(tx, attemptId)) !== null)
          throw new FileGuardError(
            "publication_recorded_compensation_required",
          );
        await recoverObsoletePublication({ context, tx, attemptId, plan });
      },
      { timeout: 30_000, maxWait: 30_000 },
    );
    throw error;
  }
}

export async function assertPrevious(
  tx: Transaction,
  entry: FilePlanEntry,
  recoveryEpoch: number,
): Promise<void> {
  const published = await tx.libraryAsset.findUnique({
    where: { id: entry.assetId },
  });
  if (published !== null) {
    await assertDefaultPhysicalAsset(tx, published.id);
    if (published.edition !== "default")
      throw new FileGuardError("edition_not_available");
    if (
      published.checksum !== entry.checksum ||
      !published.owned ||
      published.ownershipEpoch !== recoveryEpoch ||
      published.state !== "published"
    )
      throw new FileGuardError("publication_conflict");
    return;
  }
  const current = await tx.assetCoverage.findMany({
    where: {
      mediaId: { in: entry.mediaIds },
      edition: "default",
      current: true,
    },
    include: {
      asset: { include: { subtitles: { where: { state: "installed" } } } },
    },
  });
  if (entry.previousAssetId === null) {
    if (current.length > 0) throw new FileGuardError("asset_version_changed");
  } else if (
    current.length !== entry.mediaIds.length ||
    current.some(
      (coverage) =>
        coverage.assetId !== entry.previousAssetId ||
        coverage.asset.version !== entry.previousVersion ||
        coverage.asset.checksum !== entry.previousChecksum ||
        !coverage.asset.owned,
    )
  )
    throw new FileGuardError("asset_version_changed");
  if (
    current.some((coverage) => coverage.asset.ownershipEpoch !== recoveryEpoch)
  )
    throw new FileGuardError("asset_ownership_unconfirmed");
  if (
    current.some(
      (coverage) =>
        z
          .object({ handoffSidecarsUnresolved: z.boolean().optional() })
          .parse(coverage.asset.properties).handoffSidecarsUnresolved === true,
    )
  )
    throw new FileGuardError("sidecar_ownership_unconfirmed");
  const previous = current[0]?.asset;
  if (previous !== undefined) {
    await assertDefaultPhysicalAsset(tx, previous.id);
    const sidecars = ownedSubtitleSidecars(previous);
    if (
      sidecars.length !== entry.previousSidecars.length ||
      entry.previousSidecars.some(
        (item) =>
          !sidecars.some(
            (subtitle) =>
              subtitle.id === item.subtitleId &&
              subtitle.checksum === item.checksum,
          ),
      )
    )
      throw new FileGuardError("subtitle_manifest_changed");
  }
}

export async function commitPublication(input: {
  tx: Transaction;
  entry: FilePlanEntry;
  context: FileContext;
  torrentId: string | null;
  recoveryEpoch: number;
}): Promise<void> {
  const { tx, entry, torrentId } = input;
  if (
    (await tx.libraryAsset.findUnique({ where: { id: entry.assetId } })) !==
    null
  )
    return;
  if (entry.previousAssetId !== null) {
    if (entry.previousChecksum === null || entry.previousVersion === null)
      throw new FileGuardError("previous_asset_unproven");
    await tx.assetCoverage.updateMany({
      where: { assetId: entry.previousAssetId, current: true },
      data: { current: false },
    });
    await tx.libraryAsset.update({
      where: { id: entry.previousAssetId },
      data: {
        path: storedFilePath(
          input.context,
          entry.libraryKind,
          "control",
          `rollback/${entry.operationId}`,
        ),
        state: "superseded",
        supersededByAssetId: entry.assetId,
        version: { increment: 1 },
      },
    });
    for (const sidecar of entry.previousSidecars)
      await tx.subtitleAsset.update({
        where: { id: sidecar.subtitleId },
        data: {
          path: storedFilePath(
            input.context,
            entry.libraryKind,
            "control",
            `quarantine/${sidecar.quarantineId}`,
          ),
        },
      });
    await advanceSubtitleBindings(tx, {
      assetId: entry.previousAssetId,
      checksum: entry.previousChecksum,
      epoch: input.recoveryEpoch,
      fromVersion: entry.previousVersion,
      toVersion: entry.previousVersion + 1,
      fromState: "installed",
      sidecarIds: entry.previousSidecars.map((item) => item.subtitleId),
      state: "superseded",
    });
  }
  const variantMetadata = await readAssetVariantMetadata(tx, entry.mediaIds);
  await tx.libraryAsset.create({
    data: {
      id: entry.assetId,
      edition: "default",
      editionRootId: await defaultPhysicalRoot(tx, entry.mediaIds),
      ...variantMetadata,
      path: storedFilePath(
        input.context,
        entry.libraryKind,
        "library",
        entry.libraryPath,
      ),
      sourcePath: storedFilePath(
        input.context,
        entry.libraryKind,
        "downloads",
        entry.downloadPath,
      ),
      torrentId,
      sizeBytes: BigInt(entry.sizeBytes),
      checksum: entry.checksum,
      properties: entry.properties ?? Prisma.JsonNull,
      owned: true,
      ownershipEpoch: input.recoveryEpoch,
      state: "published",
      coverage: {
        create: entry.mediaIds.map((mediaId) => ({ mediaId, current: true })),
      },
    },
  });
  await tx.mediaItem.updateMany({
    where: { id: { in: entry.mediaIds } },
    data: {
      availability: "importing" as const,
      version: { increment: 1 },
    },
  });
  await mirrorDefaultAvailability(tx, entry.mediaIds, "importing");
  await tx.applicationEvent.createMany({
    data: entry.mediaIds.map((mediaId) => ({
      mediaId,
      kind: "files_published",
      payload: {
        assetId: entry.assetId,
        previousAssetId: entry.previousAssetId,
      },
    })),
  });
}
