import {
  loadSeriesPackSealParentV1,
  writeSeriesPackSealOutcomeV1,
} from "./seal-data.ts";
import type { FileContext } from "#automation/files/types.ts";
import { FileGuardError } from "#automation/files/types.ts";
import type { MediaAttemptOperation } from "#shared/automation.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { readSeriesPackInverseV1 } from "#infrastructure/acquisition-identity/series-pack/publication/inverse-receipts.ts";
import { readSeriesPackPhysicalV1 } from "#infrastructure/acquisition-identity/series-pack/publication/receipts.ts";
import { SeriesPackPublicationOutcomeV3Schema } from "#shared/acquisition/series-pack-publication-v1.ts";
import {
  preparePublicationStores,
  publicationRecording,
  withPublicationPaths,
} from "#automation/publication-proof/recording.ts";
import { seriesPackPublicationContextV1 } from "./context.ts";
import { prepareSeriesPackPublicationProofV1 } from "./proof.ts";
import { authorizeSeriesPackInverseV1 } from "./inverse-current.ts";

export async function sealSeriesPackCompensationV1(
  initial: FileContext,
  raw: MediaAttemptOperation,
) {
  const { fixed, input, parent, alreadySealed } =
    await loadSeriesPackSealParentV1(initial, raw, {
      expectedKind: "compensated",
      mismatchError: "publication_compensation_committed",
    });
  if (alreadySealed) return { status: "compensated" as const };
  const invocation = await seriesPackPublicationContextV1(fixed, input);
  const rows = await initial.db.operation.findMany({
    where: {
      targetId: input.attemptId,
      kind: {
        in: [
          "publish_series_pack_members_v1",
          "compensate_series_pack_members_v1",
        ],
      },
    },
  });
  const forward = rows
    .filter((row) => row.kind === "publish_series_pack_members_v1")
    .map((row) => readSeriesPackPhysicalV1(row))
    .sort((a, b) => a.command.batchIndex - b.command.batchIndex);
  const inverse = rows
    .filter((row) => row.kind === "compensate_series_pack_members_v1")
    .map((row) => readSeriesPackInverseV1(row))
    .sort((a, b) => a.command.batchIndex - b.command.batchIndex);
  if (
    inverse.length !==
      parent.reference.intent.seriesPackPublication.preparations.length ||
    inverse.some(
      (receipt, index) =>
        receipt.command.batchIndex !== index ||
        receipt.command.intentHash !== parent.reference.intentHash ||
        receipt.command.operationId !== input.operationId,
    )
  )
    throw new FileGuardError("series_pack_compensation_incomplete");
  const context = await prepareSeriesPackPublicationProofV1(
    invocation.context,
    invocation.plan,
    parent.reference,
  );
  const stores = await preparePublicationStores(context, {
    transitionId: parent.reference.transitionId,
    plan: invocation.plan,
  });
  const recording = publicationRecording(context, parent.reference, stores, {
    inverse: { continuationId: null },
  });
  const last = inverse.at(-1);
  if (
    last === undefined ||
    recording.state.next !== undefined ||
    identityHash(last.completion.effects) !== identityHash(recording.state.refs)
  )
    throw new FileGuardError("series_pack_compensation_incomplete");
  await context.db.$transaction(
    async (tx) => {
      const assertActive = await authorizeSeriesPackInverseV1(
        tx,
        context,
        parent.reference,
      );
      await withPublicationPaths(
        context,
        invocation.plan,
        recording.operations(() =>
          Promise.reject(new Error("Compensation seal cannot perform effects")),
        ),
        async () => {
          await recording.assertCurrent();
          const locked = await tx.mediaPublicationTransition.findUniqueOrThrow({
            where: { id: parent.reference.transitionId },
          });
          if (locked.outcome !== null)
            throw new FileGuardError("series_pack_inverse_already_settled");
          const plannedAssetIds = parent.reference.intent.entries.map(
            (item) => item.entry.assetId,
          );
          if (
            (await tx.libraryAsset.count({
              where: { id: { in: plannedAssetIds } },
            })) > 0
          )
            throw new FileGuardError("series_pack_inverse_assets_committed");
          const entries = parent.reference.intent.entries.map((item) => {
            const physical = inverse
              .flatMap((receipt) => receipt.completion.entries)
              .find(
                (entry) => entry.entryOperationId === item.entry.operationId,
              );
            if (physical === undefined)
              throw new FileGuardError("series_pack_compensation_incomplete");
            return {
              entryOperationId: item.entry.operationId,
              predecessor: item.predecessor,
              successor: null,
              participants: physical.participants,
              journals: physical.journals,
            };
          });
          const sealOperationId = crypto.randomUUID();
          const refs = (receipts: typeof forward | typeof inverse) =>
            receipts.map((receipt) => ({
              operationId: receipt.operationId,
              batchIndex: receipt.command.batchIndex,
              completionHash: receipt.completionHash,
            }));
          const outcome = SeriesPackPublicationOutcomeV3Schema.parse({
            schemaVersion: 3,
            kind: "compensated",
            transitionId: parent.reference.transitionId,
            intentHash: parent.reference.intentHash,
            filePlanHash: parent.reference.intent.filePlanHash,
            birthEpoch: parent.reference.intent.birthEpoch,
            effects: recording.state.refs,
            entries,
            completedAt: new Date().toISOString(),
            seriesPackPublication: {
              schemaVersion: 1,
              sealOperationId,
              publishReceipts: refs(forward),
              compensationReceipts: refs(inverse),
            },
          });
          await tx.acquisitionAttempt.update({
            where: { id: input.attemptId },
            data: {
              state: "obsolete",
              failure: { reason: "publication_compensated" },
            },
          });
          await tx.acquisitionReservation.deleteMany({
            where: { attemptId: input.attemptId },
          });
          await writeSeriesPackSealOutcomeV1(tx, {
            sealOperationId,
            request: input,
            transitionId: parent.reference.transitionId,
            intentHash: parent.reference.intentHash,
            outcome,
          });
          assertActive();
          await context.checkpoint(
            "series-pack-compensation-seal-before-commit",
          );
        },
      );
    },
    { timeout: 30_000, maxWait: 30_000 },
  );
  return { status: "compensated" as const };
}
