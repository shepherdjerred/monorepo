import type { FileContext } from "#automation/files/types.ts";
import { FileGuardError } from "#automation/files/types.ts";
import { prepareRecordedPublicationProof } from "#automation/publication-proof/embedded.ts";
import { withPublicationPaths } from "#automation/publication-proof/recording.ts";
import { captureEntry } from "#automation/publication-proof/intent.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { lockPublicationSnapshots } from "#infrastructure/publication-proof/locked-snapshots.ts";
import {
  SeriesPackPublicationInputV1Schema,
  SeriesPackPublicationPreparedV1Schema,
  type SeriesPackPublicationInputV1,
  type SeriesPackPublicationBatchResultV1,
} from "#shared/acquisition/series-pack-publication-v1.ts";
import {
  readSeriesPackPreparationV1,
  seriesPackPreparationKeyV1,
  createSeriesPackPreparationV1,
} from "#infrastructure/acquisition-identity/series-pack/publication/receipts.ts";
import {
  seriesPackPublicationContextV1,
  seriesPackPublicationEntriesV1,
  createSeriesPackReadOnlyFilesV1,
} from "./context.ts";
import { authorizeSeriesPackPublicationV1 } from "./current.ts";
import {
  admitUpgradePublication,
  requireUpgradeOverlapProof,
} from "#automation/files/upgrade-overlap/promotion.ts";

/** Four real snapshots per invocation; preparation is durable but grants no forward IO. */
export async function prepareSeriesPackMembersPublicationV1(
  initial: FileContext,
  raw: SeriesPackPublicationInputV1,
): Promise<SeriesPackPublicationBatchResultV1<"prepared">> {
  const input = SeriesPackPublicationInputV1Schema.parse(raw);
  const invocation = await seriesPackPublicationContextV1(initial, input);
  const selected = seriesPackPublicationEntriesV1(
    invocation.plan,
    input.batchIndex,
  );
  const previous = await initial.db.operation.findUnique({
    where: {
      idempotencyKey: seriesPackPreparationKeyV1(
        input.attemptId,
        input.batchIndex,
      ),
    },
  });
  const next = input.batchIndex + 1;
  const result = (
    receiptId: string,
  ): SeriesPackPublicationBatchResultV1<"prepared"> => ({
    status: "prepared",
    receiptId,
    nextBatchIndex: next * 4 < invocation.plan.length ? next : null,
  });
  if (previous !== null) {
    const receipt = readSeriesPackPreparationV1(previous);
    if (identityHash(receipt.prepared.scope) !== identityHash(invocation.scope))
      throw new FileGuardError("series_pack_publication_scope_changed");
    return result(receipt.operationId);
  }
  await admitUpgradePublication(
    invocation.context,
    invocation.plan,
    invocation.attempt,
    {
      input: {
        kind: "series-pack",
        operationId: input.operationId,
        attemptId: input.attemptId,
      },
    },
  );
  const context = await prepareRecordedPublicationProof(
    invocation.context,
    selected,
    input.attemptId,
  );
  const receipt = await context.db.$transaction(
    async (tx) => {
      const authority = await authorizeSeriesPackPublicationV1(
        tx,
        { ...invocation, context },
        selected,
      );
      const snapshots = await lockPublicationSnapshots(tx, {
        attemptId: input.attemptId,
        mediaIds: invocation.scope.mediaIds,
        entries: invocation.plan.map((entry) => ({ entry })),
      });
      const files = createSeriesPackReadOnlyFilesV1(context);
      return withPublicationPaths(
        context,
        selected,
        [{ kind: "tv", files }],
        async () => {
          await requireUpgradeOverlapProof(
            tx,
            invocation.plan,
            authority.attempt,
            {
              input: {
                kind: "series-pack",
                operationId: input.operationId,
                attemptId: input.attemptId,
              },
              phase: "prepare",
              context,
            },
          );
          const entries = [];
          for (const entry of selected)
            entries.push(await captureEntry(tx, context, entry, snapshots));
          const prepared = SeriesPackPublicationPreparedV1Schema.parse({
            schemaVersion: 1,
            scope: invocation.scope,
            scopeHash: identityHash(invocation.scope),
            batchIndex: input.batchIndex,
            entries,
          });
          const saved = await createSeriesPackPreparationV1(
            tx,
            prepared,
            authority.attempt.filePlan,
          );
          authority.assertActive();
          await context.checkpoint(
            "series-pack-publication-preparation-before-commit",
          );
          return saved;
        },
      );
    },
    { timeout: 30_000, maxWait: 30_000 },
  );
  return result(receipt.operationId);
}
