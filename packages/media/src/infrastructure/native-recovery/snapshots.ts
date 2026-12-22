import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import { parseJsonValue } from "#migration/profile-import.ts";
import { QualityRulesSchema } from "#shared/api.ts";
import { defaultIntent } from "#shared/editions/scope.ts";
import {
  historicalDefaultIntent,
  historicalDefaultRow,
} from "./legacy-snapshot.ts";
import {
  historicalRequest,
  historicalRequestSelect,
} from "./historical-request.ts";

export function nativeJson(value: unknown) {
  const encoded = JSON.stringify(value);
  return parseJsonValue(JSON.parse(encoded));
}
export function nativeAttempt(row: {
  id: string;
  releaseId: string;
  sponsorRequestId: string | null;
  mediaIds: string[];
  generations: Prisma.JsonValue;
  state: string;
  torrentId: string | null;
  operationId: string;
  coordinatorOperationId: string | null;
  failure: Prisma.JsonValue;
  filePlan: Prisma.JsonValue;
  recoveryEpoch: number;
}) {
  return nativeJson({
    id: row.id,
    releaseId: row.releaseId,
    sponsorRequestId: row.sponsorRequestId,
    mediaIds: row.mediaIds,
    generations: row.generations,
    state: row.state,
    torrentId: row.torrentId,
    operationId: row.operationId,
    coordinatorOperationId: row.coordinatorOperationId,
    failure: row.failure,
    filePlan: row.filePlan,
    recoveryEpoch: row.recoveryEpoch,
  });
}
const Record = z.object({ id: z.uuid() }).catchall(z.json());
const Request = Record.extend({
  mediaId: z.uuid(),
  userId: z.uuid(),
  active: z.boolean(),
  version: z.int(),
});
const Coverage = z
  .object({
    rootRequestId: z.uuid(),
    requestId: z.uuid(),
    mediaId: z.uuid(),
    active: z.boolean(),
    sourceVersion: z.int(),
  })
  .catchall(z.json());
export const NativeHouseholdSchema = z.strictObject({
  requests: z.array(Request).max(1000),
  coverage: z.array(Coverage).max(1000),
  personalHolds: z
    .array(
      Record.extend({
        mediaId: z.uuid(),
        userId: z.uuid(),
        isPin: z.boolean(),
      }),
    )
    .max(1000),
  recoveryHolds: z
    .array(
      z
        .object({ mediaId: z.uuid(), recoveryEpoch: z.int(), version: z.int() })
        .catchall(z.json()),
    )
    .max(100),
});
export const NativeLifecycleSchema = z.strictObject({
  attempts: z
    .array(
      Record.extend({
        recoveryEpoch: z.int(),
        state: z.string(),
        mediaIds: z.array(z.uuid()),
      }),
    )
    .max(100),
  reservations: z
    .array(
      z
        .object({ mediaId: z.uuid(), attemptId: z.uuid(), generation: z.int() })
        .catchall(z.json()),
    )
    .max(100),
  retention: z
    .array(
      Record.extend({
        mediaId: z.uuid(),
        generation: z.int(),
        state: z.string(),
      }),
    )
    .max(100),
  cleanup: z.array(Record).max(100),
});

export async function nativeHousehold(
  tx: Prisma.TransactionClient,
  ids: string[],
  ancestors: string[],
) {
  const coverage = await tx.requestCoverage.findMany({
    where: { edition: "default", mediaId: { in: ids } },
    orderBy: [{ rootRequestId: "asc" }, { mediaId: "asc" }],
    take: 1001,
  });
  const requests = await tx.mediaRequest.findMany({
    select: historicalRequestSelect,
    where: {
      edition: "default",
      OR: [
        { mediaId: { in: [...ids, ...ancestors] } },
        { id: { in: coverage.map((row) => row.rootRequestId) } },
      ],
    },
    orderBy: { id: "asc" },
    take: 1001,
  });
  const personalHolds = await tx.retentionHold.findMany({
    where: { edition: "default", mediaId: { in: ids } },
    orderBy: { id: "asc" },
    take: 1001,
  });
  const recoveryHolds = await tx.recoveryHold.findMany({
    where: { edition: "default", mediaId: { in: ids } },
    orderBy: { mediaId: "asc" },
  });
  return NativeHouseholdSchema.parse(
    nativeJson({
      requests: requests.map((row) => historicalRequest(row)),
      coverage: coverage.map((row) => historicalDefaultRow(row)),
      personalHolds: personalHolds.map((row) => historicalDefaultRow(row)),
      recoveryHolds: recoveryHolds.map((row) => historicalDefaultRow(row)),
    }),
  );
}

export async function loadNativeMediaItems(
  tx: Prisma.TransactionClient,
  ids: string[],
) {
  return tx.mediaItem.findMany({
    where: { id: { in: ids } },
    include: {
      intents: { where: { edition: "default" }, include: { profile: true } },
      parent: { include: { parent: true } },
    },
    orderBy: { id: "asc" },
  });
}

type LoadedNativeMediaItem = Awaited<
  ReturnType<typeof loadNativeMediaItems>
>[number];

export function serializeNativeMediaItem(row: LoadedNativeMediaItem) {
  const intent = defaultIntent(row.intents);
  const parent = row.parent;
  return {
    id: row.id,
    title: row.title,
    kind: row.kind,
    version: row.version,
    tmdbId: row.tmdbId,
    externalIds: row.externalIds,
    seasonNumber: row.seasonNumber,
    episodeNumber: row.episodeNumber,
    parent:
      parent === null
        ? null
        : {
            id: parent.id,
            version: parent.version,
            tmdbId: parent.tmdbId,
            externalIds: parent.externalIds,
            parent:
              parent.parent === null
                ? null
                : {
                    id: parent.parent.id,
                    version: parent.parent.version,
                    tmdbId: parent.parent.tmdbId,
                    externalIds: parent.parent.externalIds,
                  },
          },
    intent:
      intent === null
        ? null
        : nativeJson({
            ...historicalDefaultIntent(intent),
            profile: undefined,
          }),
    profile:
      intent?.profile == null
        ? null
        : {
            id: intent.profile.id,
            version: intent.profile.version,
            rules: QualityRulesSchema.parse(intent.profile.rules),
          },
  };
}

export async function loadScopedLibraryAssets(
  tx: Prisma.TransactionClient,
  options: {
    assetIds: string[];
    expectedState: string;
    recoveryEpoch: number;
    invalidMessage: string;
  },
) {
  const assets = await tx.libraryAsset.findMany({
    where: { id: { in: options.assetIds } },
    include: {
      coverage: { where: { current: true }, orderBy: { mediaId: "asc" } },
    },
    orderBy: { id: "asc" },
  });
  if (
    assets.length !== options.assetIds.length ||
    assets.some(
      (asset) =>
        !asset.owned ||
        asset.state !== options.expectedState ||
        asset.checksum === null ||
        asset.ownershipEpoch < 0 ||
        asset.ownershipEpoch >= options.recoveryEpoch ||
        asset.coverage.length === 0,
    )
  )
    throw new Error(options.invalidMessage);
  return assets;
}

export function snapshotNativeFileBase<TSubtitles>(
  asset: {
    id: string;
    version: number;
    path: string;
    checksum: string | null;
    sizeBytes: bigint;
    ownershipEpoch: number;
    properties: Prisma.JsonValue;
    coverage: readonly { mediaId: string }[];
  },
  libraryKind: "movies" | "tv",
  subtitles: TSubtitles,
) {
  return {
    assetId: asset.id,
    assetVersion: asset.version,
    canonicalPath: asset.path,
    libraryKind,
    checksum: asset.checksum,
    sizeBytes: asset.sizeBytes.toString(),
    ownershipEpoch: asset.ownershipEpoch,
    properties: asset.properties,
    mediaIds: asset.coverage.map((row) => row.mediaId),
    subtitles,
  };
}

export async function loadNativeLifecycleRows(
  tx: Prisma.TransactionClient,
  ids: string[],
  assetIds: string[],
  options: { reservationTake?: number } = {},
) {
  const attempts = await tx.acquisitionAttempt.findMany({
    where: { edition: "default", mediaIds: { hasSome: ids } },
    orderBy: { id: "asc" },
    take: 101,
  });
  const reservations = await tx.acquisitionReservation.findMany({
    where: { edition: "default", mediaId: { in: ids } },
    orderBy: { mediaId: "asc" },
    ...(options.reservationTake === undefined
      ? {}
      : { take: options.reservationTake }),
  });
  const retention = await tx.retentionDecision.findMany({
    where: { edition: "default", mediaId: { in: ids } },
    orderBy: { id: "asc" },
    take: 101,
  });
  const cleanup = await tx.upgradeCleanup.findMany({
    where: {
      OR: [
        { assetId: { in: assetIds } },
        { successorAssetId: { in: assetIds } },
      ],
    },
    orderBy: { id: "asc" },
    take: 101,
  });
  return { attempts, reservations, retention, cleanup };
}

export function serializeNativeLifecycleRows(
  rows: Awaited<ReturnType<typeof loadNativeLifecycleRows>>,
) {
  return NativeLifecycleSchema.parse(
    nativeJson({
      attempts: rows.attempts.map((attempt) => nativeAttempt(attempt)),
      reservations: rows.reservations.map((row) => historicalDefaultRow(row)),
      retention: rows.retention.map((row) => historicalDefaultRow(row)),
      cleanup: rows.cleanup,
    }),
  );
}

export async function nativeLifecycle(
  tx: Prisma.TransactionClient,
  ids: string[],
  assetIds: string[],
  settled: {
    decisionIds?: readonly string[];
    attemptIds?: readonly string[];
  } = {},
) {
  const {
    decisionIds: settledDecisionIds = [],
    attemptIds: settledAttemptIds = [],
  } = settled;
  const rows = await loadNativeLifecycleRows(tx, ids, assetIds);
  const { attempts, reservations, retention } = rows;
  if (
    reservations.length > 0 ||
    attempts.some(
      (row) =>
        !settledAttemptIds.includes(row.id) &&
        !["completed", "cancelled", "obsolete", "rolled_back"].includes(
          row.state,
        ),
    ) ||
    retention.some(
      (row) =>
        row.manifest !== null &&
        !["cancelled", "restored", "purged"].includes(row.state) &&
        !settledDecisionIds.includes(row.id),
    )
  )
    throw new Error(
      "Native recovery lifecycle requires separate reconciliation",
    );
  return serializeNativeLifecycleRows(rows);
}
