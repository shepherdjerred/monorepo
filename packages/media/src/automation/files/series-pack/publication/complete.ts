import {
  loadSeriesPackSealParentV1,
  writeSeriesPackSealOutcomeV1,
} from "./seal-data.ts";
import type { FileContext } from "#automation/files/types.ts";
import { FileGuardError } from "#automation/files/types.ts";
import type { MediaAttemptOperation } from "#shared/automation.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import {
  loadSeriesPackPreparationsV1,
  readSeriesPackPhysicalV1,
} from "#infrastructure/acquisition-identity/series-pack/publication/receipts.ts";
import { SeriesPackPublicationOutcomeV3Schema } from "#shared/acquisition/series-pack-publication-v1.ts";
import {
  preparePublicationStores,
  publicationRecording,
  withPublicationPaths,
} from "#automation/publication-proof/recording.ts";
import { seriesPackPublicationContextV1 } from "./context.ts";
import { authorizeSeriesPackPublicationV1 } from "./current.ts";
import { prepareSeriesPackPublicationProofV1 } from "./proof.ts";
import { writeSeriesPackPublicationEntryV1 } from "./write-entry.ts";

/** All DB publication is one transaction; immutable batch parents never stand in for write outputs. */
export async function sealSeriesPackPublicationOutcomeV1(
  initial: FileContext,
  raw: MediaAttemptOperation,
) {
  const { fixed, input, parent, alreadySealed } =
    await loadSeriesPackSealParentV1(initial, raw, {
      expectedKind: "published",
      mismatchError: "series_pack_publication_compensated",
    });
  if (alreadySealed) return { status: "published" as const };
  const invocation = await seriesPackPublicationContextV1(fixed, input);
  const preparations = await loadSeriesPackPreparationsV1(
    initial.db,
    invocation.scope,
  );
  if (
    identityHash(
      preparations.map((receipt) => ({
        operationId: receipt.operationId,
        batchIndex: receipt.prepared.batchIndex,
        preparedHash: receipt.preparedHash,
      })),
    ) !==
    identityHash(parent.reference.intent.seriesPackPublication.preparations)
  )
    throw new FileGuardError("series_pack_publication_preparations_changed");
  const rows = await initial.db.operation.findMany({
    where: {
      targetId: input.attemptId,
      kind: "publish_series_pack_members_v1",
    },
  });
  const receipts = rows
    .map((row) => readSeriesPackPhysicalV1(row))
    .sort((a, b) => a.command.batchIndex - b.command.batchIndex);
  if (
    receipts.length !== preparations.length ||
    receipts.some(
      (receipt, index) =>
        receipt.command.batchIndex !== index ||
        receipt.command.intentHash !== parent.reference.intentHash ||
        receipt.command.operationId !== input.operationId ||
        identityHash(receipt.command.entryOperationIds) !==
          identityHash(
            preparations[index]?.prepared.entries.map(
              ({ entry }) => entry.operationId,
            ),
          ),
    )
  )
    throw new FileGuardError("series_pack_publication_effects_incomplete");
  const context = await prepareSeriesPackPublicationProofV1(
    invocation.context,
    invocation.plan,
    parent.reference,
  );
  const stores = await preparePublicationStores(context, {
    transitionId: parent.reference.transitionId,
    plan: invocation.plan,
  });
  const recording = publicationRecording(context, parent.reference, stores);
  const last = receipts.at(-1);
  if (
    last === undefined ||
    recording.state.next !== undefined ||
    identityHash(last.completion.effects) !== identityHash(recording.state.refs)
  )
    throw new FileGuardError("series_pack_publication_effect_prefix_changed");
  await context.db.$transaction(
    async (tx) => {
      const authority = await authorizeSeriesPackPublicationV1(
        tx,
        { ...invocation, context },
        invocation.plan,
      );
      const operations = recording.operations(() =>
        Promise.reject(
          new Error("Publication seal cannot perform forward effects"),
        ),
      );
      await withPublicationPaths(
        context,
        invocation.plan,
        operations,
        async () => {
          await recording.assertCurrent();
          const locked = await tx.mediaPublicationTransition.findUniqueOrThrow({
            where: { id: parent.reference.transitionId },
          });
          if (locked.outcome !== null)
            throw new FileGuardError("series_pack_publication_already_settled");
          const plannedAssetIds = parent.reference.intent.entries.map(
            (item) => item.entry.assetId,
          );
          if (
            (await tx.libraryAsset.count({
              where: { id: { in: plannedAssetIds } },
            })) > 0
          )
            throw new FileGuardError(
              "series_pack_publication_assets_already_exist",
            );
          const entries = [];
          for (const item of parent.reference.intent.entries) {
            const physical = receipts
              .flatMap((receipt) => receipt.completion.entries)
              .find(
                (entry) => entry.entryOperationId === item.entry.operationId,
              );
            if (physical === undefined)
              throw new FileGuardError(
                "series_pack_publication_effects_incomplete",
              );
            const written = await writeSeriesPackPublicationEntryV1(tx, {
              context,
              entry: item.entry,
              predecessor: item.predecessor,
              torrentId: authority.attempt.torrentId,
              epoch: invocation.scope.birthEpoch,
            });
            entries.push({
              entryOperationId: item.entry.operationId,
              ...written,
              participants: physical.participants,
              journals: physical.journals,
            });
          }
          const sealOperationId = crypto.randomUUID();
          const outcome = SeriesPackPublicationOutcomeV3Schema.parse({
            schemaVersion: 3,
            kind: "published",
            transitionId: parent.reference.transitionId,
            intentHash: parent.reference.intentHash,
            filePlanHash: invocation.scope.filePlanHash,
            birthEpoch: invocation.scope.birthEpoch,
            effects: recording.state.refs,
            entries,
            completedAt: new Date().toISOString(),
            seriesPackPublication: {
              schemaVersion: 1,
              sealOperationId,
              publishReceipts: receipts.map((receipt) => ({
                operationId: receipt.operationId,
                batchIndex: receipt.command.batchIndex,
                completionHash: receipt.completionHash,
              })),
            },
          });
          await tx.acquisitionAttempt.update({
            where: { id: input.attemptId },
            data: { state: "imported" },
          });
          await writeSeriesPackSealOutcomeV1(tx, {
            sealOperationId,
            request: input,
            transitionId: parent.reference.transitionId,
            intentHash: parent.reference.intentHash,
            outcome,
          });
          authority.assertActive();
          await recording.assertCurrent();
          await context.checkpoint("series-pack-publication-before-commit");
        },
      );
    },
    { timeout: 30_000, maxWait: 30_000 },
  );
  return { status: "published" as const };
}
