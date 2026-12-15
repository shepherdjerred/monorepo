import { assertDefaultPhysicalAsset } from "#infrastructure/handoff/default-edition.ts";
import path from "node:path";
import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import {
  NativeRecoveryScopeSchema,
  type PrepareNativeRecoverySchema,
} from "#shared/native-recovery.ts";
import { snapshotNativeSubtitles } from "#automation/native-subtitles/snapshot.ts";
import { snapshotNativeSubtitlePolicies } from "#automation/native-subtitles/policies.ts";
import { RecoveryInputSchema } from "#infrastructure/recovery.ts";
import { resolveNativeStorageRoots } from "./storage-provenance.ts";
import type { ApprovedStorageRoot } from "#shared/canonical-storage.ts";
import {
  nativeHousehold,
  nativeLifecycle,
  loadNativeMediaItems,
  serializeNativeMediaItem,
  loadScopedLibraryAssets,
  snapshotNativeFileBase,
} from "./snapshots.ts";
import { snapshotNativeTorrents } from "./torrent-snapshots.ts";
import { assertNoSubtitleReplacement } from "#infrastructure/subtitle-replacement/locks.ts";
import { nativeTerminalDependencies } from "./terminal-lifecycle.ts";
import { NativePublishedScopeSchema } from "#shared/native-recovery/lifecycle.ts";
import { settledNativeQuarantines } from "#infrastructure/native-quarantine/settled.ts";
import { settledNativeCompensations } from "#infrastructure/native-compensation/settled.ts";
import { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { ArchiveReceiptProjection } from "#infrastructure/native-archive/receipt-projection.ts";

export async function assertNativeRestore(
  tx: Prisma.TransactionClient,
  input: z.infer<typeof PrepareNativeRecoverySchema>,
  budget = new PublicationAuthorityReadBudget(),
) {
  const operation = await tx.operation.findUniqueOrThrow({
    where: { id: input.restoreOperationId },
  });
  const request = RecoveryInputSchema.parse(operation.payload);
  budget.consume(1);
  const result = z
    .strictObject({
      recoveryId: z.uuid(),
      previousEpoch: z.int().nonnegative(),
      recoveryEpoch: z.int().positive(),
      mode: z.literal("observe"),
    })
    .parse(operation.result);
  if (
    operation.kind !== "restore_observe" ||
    operation.status !== "completed" ||
    operation.idempotencyKey !== `restore-observe:${request.recoveryId}` ||
    result.recoveryId !== request.recoveryId ||
    result.previousEpoch !== request.expectedEpoch ||
    result.recoveryEpoch !== result.previousEpoch + 1 ||
    result.recoveryEpoch !== input.recoveryEpoch
  )
    throw new Error(
      "Native recovery requires the exact completed restore observation",
    );
  return result;
}

export async function buildNativeScope(
  tx: Prisma.TransactionClient,
  input: z.infer<typeof PrepareNativeRecoverySchema>,
  budget = new PublicationAuthorityReadBudget(),
  reviewedStorageRoots?: ApprovedStorageRoot[],
) {
  const projection = new ArchiveReceiptProjection(tx, budget);
  await assertNativeRestore(tx, input, budget);
  const assetIds = [...new Set(input.assetIds)].sort();
  await assertNoSubtitleReplacement(tx, assetIds);
  if (assetIds.length !== input.assetIds.length)
    throw new Error("Native recovery duplicate asset selection");
  const assets = await loadScopedLibraryAssets(tx, {
    assetIds,
    expectedState: "published",
    recoveryEpoch: input.recoveryEpoch,
    invalidMessage:
      "Native recovery requires owned published assets from an earlier epoch",
  });
  for (const asset of assets) await assertDefaultPhysicalAsset(tx, asset.id);
  const ids = [
    ...new Set(
      assets.flatMap((row) => row.coverage.map((item) => item.mediaId)),
    ),
  ].sort();
  if (ids.length > 100)
    throw new Error("Native recovery coverage bound exceeded");
  const rows = await loadNativeMediaItems(tx, ids);
  if (
    rows.length !== ids.length ||
    rows.some((row) => !["movie", "episode"].includes(row.kind))
  )
    throw new Error("Native recovery unresolved physical coverage");
  if (
    (await tx.assetCoverage.count({
      where: {
        mediaId: { in: ids },
        current: true,
        assetId: { notIn: assetIds },
      },
    })) > 0
  )
    throw new Error(
      "Native recovery requires complete current physical coverage",
    );
  const files = [];
  for (const asset of assets) {
    const kinds = new Set(
      rows
        .filter((row) => asset.coverage.some((item) => item.mediaId === row.id))
        .map((row) => row.kind),
    );
    if (kinds.size !== 1)
      throw new Error("Native recovery mixed physical coverage");
    const libraryKind = kinds.has("movie") ? "movies" : "tv";
    const relative = path.relative(`/data/${libraryKind}`, asset.path);
    if (
      relative.length === 0 ||
      relative.startsWith("..") ||
      path.isAbsolute(relative)
    )
      throw new Error("Native recovery path outside canonical library");
    files.push(
      snapshotNativeFileBase(
        asset,
        libraryKind,
        await snapshotNativeSubtitles(tx, asset.id),
      ),
    );
  }
  const torrents = await snapshotNativeTorrents(tx, assetIds, {
    invalidMessage: "Native torrent has invalid observation kind",
  });
  const ancestry = rows.flatMap((row) =>
    [row.parent?.id, row.parent?.parent?.id].filter((id) => id !== undefined),
  );
  const settledQuarantines = await settledNativeQuarantines(
    tx,
    NativeRecoveryScopeSchema.shape.files.parse(files),
    budget,
  );
  const settledCompensations = await settledNativeCompensations(
    tx,
    assetIds,
    budget,
    projection,
  );
  const lifecycle = await nativeLifecycle(tx, ids, assetIds, {
    decisionIds: settledQuarantines.flatMap((item) => item.decisionIds),
    attemptIds: settledCompensations.map((item) => item.settlement.attemptId),
  });
  const cleanupRows = await tx.upgradeCleanup.findMany({
    where: { id: { in: lifecycle.cleanup.map((row) => row.id) } },
    orderBy: { id: "asc" },
  });
  const terminalDependencies = await nativeTerminalDependencies(
    tx,
    cleanupRows,
    assetIds,
    budget,
  );
  return NativePublishedScopeSchema.parse({
    ...publishedVersion(
      terminalDependencies,
      settledQuarantines,
      settledCompensations,
    ),
    request: { ...input, assetIds },
    media: rows.map((row) => serializeNativeMediaItem(row)),
    files,
    storageRoots: await resolveNativeStorageRoots(
      tx,
      budget,
      reviewedStorageRoots,
    ),
    subtitlePolicies: await snapshotNativeSubtitlePolicies(tx, ids),
    household: await nativeHousehold(tx, ids, ancestry),
    lifecycle,
    torrents,
  });
}

function publishedVersion(
  terminalDependencies: Awaited<ReturnType<typeof nativeTerminalDependencies>>,
  settledQuarantines: Awaited<ReturnType<typeof settledNativeQuarantines>>,
  settledCompensations: Awaited<ReturnType<typeof settledNativeCompensations>>,
) {
  return terminalDependencies.length === 0 &&
    settledQuarantines.length === 0 &&
    settledCompensations.length === 0
    ? { schemaVersion: 1 }
    : {
        schemaVersion: 2,
        lifecycleKind: "published",
        terminalDependencies,
        ...(settledQuarantines.length === 0 ? {} : { settledQuarantines }),
        ...(settledCompensations.length === 0 ? {} : { settledCompensations }),
      };
}
