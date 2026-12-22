import type { FilePlanEntry, Transaction } from "#automation/files/types.ts";
import { FileGuardError } from "#automation/files/types.ts";
import {
  assertRuntime,
  assertPredecessorCoverageAuthorized,
} from "#automation/files/guards.ts";
import { lockAcquisitionMedia } from "#infrastructure/acquisition-identity/locks.ts";
import { lockPublicationRows } from "#infrastructure/publication-proof/locks.ts";
import {
  loadPublicationIntent,
  commitPublicationOutcome,
} from "#infrastructure/publication-proof/store.ts";
import { snapshotPublicationAsset } from "#infrastructure/publication-proof/snapshots.ts";
import { snapshotHash } from "#shared/encoding/hash.ts";
import { nativeJson } from "#shared/encoding/json.ts";
import { assertPublicationUnfenced } from "./fence.ts";
import {
  assertPublicationActive,
  type PublicationContext,
} from "./invocation.ts";
import {
  preparePublicationStores,
  publicationRecording,
  withPublicationPaths,
} from "./recording.ts";
import { publicationAuthorityGuard } from "./authority.ts";
import type { FileOperations } from "#filesystem/operations.ts";
import type { InverseAction } from "./inverse.ts";

export async function executePublicationInverse(
  files: FileOperations,
  action: InverseAction,
): Promise<void> {
  const { entry, descriptor } = action;
  if (descriptor.subtitleId === null) {
    await (entry.previousChecksum === null
      ? files.quarantine({
          operationId: descriptor.operationId,
          quarantineId: entry.assetId,
          libraryPath: entry.libraryPath,
          sha256: entry.checksum,
        })
      : files.rollbackImport({
          operationId: entry.operationId,
          rollbackOperationId: descriptor.operationId,
          libraryPath: entry.libraryPath,
          sha256: entry.checksum,
          previousSha256: entry.previousChecksum,
        }));
  } else {
    const sidecar = entry.previousSidecars.find(
      (item) => item.subtitleId === descriptor.subtitleId,
    );
    if (sidecar === undefined)
      throw new Error("Inverse sidecar missing from original plan");
    await files.restore({
      operationId: descriptor.operationId,
      quarantineId: sidecar.quarantineId,
      libraryPath: sidecar.libraryPath,
      sha256: sidecar.checksum,
    });
  }
}
import { observePublicationParticipants } from "./participants.ts";
import { PublicationOutcomeSchema } from "#shared/publication-proof/outcome.ts";
import { retireCompensatedUpgradeAliases } from "./compensated-alias.ts";

/** Same birth epoch only. Cross-restore authority is exclusively the owner-reviewed native continuation. */
export async function compensateRecordedPublication(
  context: PublicationContext,
  attemptId: string,
  plan: readonly FilePlanEntry[],
): Promise<boolean> {
  const intent = await loadPublicationIntent(context.db, attemptId);
  if (intent === null) return false;
  const settled = await context.db.mediaPublicationTransition.findUniqueOrThrow(
    { where: { id: intent.transitionId } },
  );
  const retireAliases = async (raw: unknown) => {
    const outcome = PublicationOutcomeSchema.parse(raw);
    if (outcome.kind !== "compensated")
      throw new FileGuardError("publication_compensation_committed");
    await retireCompensatedUpgradeAliases(context, intent, outcome.entries, {
      authorize: async (tx, measured) => {
        await lockAcquisitionMedia(tx, intent.intent.mediaIds);
        await assertRuntime(tx, intent.intent.birthEpoch);
        await lockPublicationRows(tx, intent.intent);
        const current = await tx.mediaPublicationTransition.findUniqueOrThrow({
          where: { id: intent.transitionId },
        });
        if (
          snapshotHash(nativeJson(current.outcome)) !==
          snapshotHash(nativeJson(outcome))
        )
          throw new FileGuardError("publication_compensation_obsolete");
        const first = intent.intent.entries[0];
        if (first === undefined)
          throw new Error("Compensation has no plan entries");
        return publicationAuthorityGuard(tx, measured, {
          libraryKind: first.entry.libraryKind,
          recoveryEpoch: intent.intent.birthEpoch,
        });
      },
    });
    return true;
  };
  if (settled.outcome !== null) {
    // loadPublicationIntent already checked the immutable raw outcome hash and parent.
    return retireAliases(settled.outcome);
  }
  const stores = await preparePublicationStores(context, {
    transitionId: intent.transitionId,
    plan,
  });
  const recording = publicationRecording(context, intent, stores, {
    inverse: { continuationId: null },
  });
  const committedOutcome = await context.db.$transaction(
    async (tx) => {
      await lockAcquisitionMedia(tx, intent.intent.mediaIds);
      await assertRuntime(tx, intent.intent.birthEpoch);
      await lockPublicationRows(tx, intent.intent);
      const attempt = await tx.acquisitionAttempt.findUniqueOrThrow({
        where: { id: attemptId },
      });
      if (
        attempt.recoveryEpoch !== intent.intent.birthEpoch ||
        snapshotHash(nativeJson(attempt.filePlan)) !==
          intent.intent.filePlanHash ||
        ["imported", "completed"].includes(attempt.state)
      )
        throw new FileGuardError("publication_compensation_obsolete");
      const authorize = async (entry: FilePlanEntry) => {
        await context.checkpoint("recorded-compensation-authorization");
        await assertRuntime(tx, intent.intent.birthEpoch);
        await assertPublicationUnfenced(tx, entry.mediaIds, [
          entry.assetId,
          ...(entry.previousAssetId === null ? [] : [entry.previousAssetId]),
        ]);
        await assertUncommitted(tx, entry, intent.intent.birthEpoch);
        assertPublicationActive(context);
      };
      for (const store of stores)
        store.bindAuthority(
          await publicationAuthorityGuard(tx, context, {
            libraryKind: store.kind,
            recoveryEpoch: intent.intent.birthEpoch,
          }),
        );
      const operations = recording.operations(authorize);
      return withPublicationPaths(context, plan, operations, async () => {
        await recording.assertCurrent();
        for (const entry of plan) await authorize(entry);
        for (const action of recording.actions) {
          const item = operations.find(
            ({ kind }) => kind === action.entry.libraryKind,
          );
          if (item === undefined)
            throw new Error("Compensation root executor missing");
          await executePublicationInverse(item.files, action);
        }
        if (recording.state.next !== undefined)
          throw new FileGuardError("publication_compensation_incomplete");
        await recording.assertCurrent();
        const entries = [];
        for (const entry of plan)
          entries.push({
            entryOperationId: entry.operationId,
            predecessor:
              entry.previousAssetId === null
                ? null
                : await snapshotPublicationAsset(tx, entry.previousAssetId),
            successor: null,
            participants: await observePublicationParticipants(context, entry),
            journals: [...recording.state.journals.entries()]
              .filter(([key]) =>
                [
                  entry.operationId,
                  `recover-${entry.assetId}`,
                  ...entry.previousSidecars.flatMap((item) => [
                    item.operationId,
                    `recover-${item.quarantineId}`,
                  ]),
                ].some(
                  (id) =>
                    key ===
                    JSON.stringify([entry.libraryKind, `journal/${id}.json`]),
                ),
              )
              .map(([, value]) => value),
          });
        const outcome = PublicationOutcomeSchema.parse({
          schemaVersion: 1,
          kind: "compensated",
          transitionId: intent.transitionId,
          intentHash: intent.intentHash,
          filePlanHash: intent.intent.filePlanHash,
          birthEpoch: intent.intent.birthEpoch,
          effects: recording.state.refs,
          entries,
          completedAt: new Date().toISOString(),
        });
        await commitPublicationOutcome(tx, {
          intent,
          outcome,
        });
        await tx.acquisitionAttempt.update({
          where: { id: attemptId },
          data: {
            state: "obsolete",
            failure: { reason: "publication_compensated" },
          },
        });
        await tx.acquisitionReservation.deleteMany({ where: { attemptId } });
        await context.checkpoint("publication-compensation-before-commit");
        for (const store of stores) store.assertActive();
        return outcome;
      });
    },
    { timeout: 30_000, maxWait: 30_000 },
  );
  return retireAliases(committedOutcome);
}

async function assertUncommitted(
  tx: Transaction,
  entry: FilePlanEntry,
  epoch: number,
) {
  if (await tx.libraryAsset.count({ where: { id: entry.assetId } }))
    throw new FileGuardError("publication_compensation_committed");
  await assertPredecessorCoverageAuthorized(tx, entry, epoch);
  if (entry.previousAssetId !== null) {
    const asset = await tx.libraryAsset.findUniqueOrThrow({
      where: { id: entry.previousAssetId },
    });
    if (
      asset.version !== entry.previousVersion ||
      asset.checksum !== entry.previousChecksum ||
      asset.state !== "published"
    )
      throw new FileGuardError("recovery_asset_changed");
  }
}
