import type { Database } from "bun:sqlite";

import type {
  PrismaClient,
  SqliteCutoverState,
} from "#generated/prisma/client/index.js";
import {
  mapAlertEventRow,
  mapAlertOccurrenceLabelRow,
  mapAlertOccurrenceRow,
  mapArchivedSpanRow,
  mapArchivedTraceRow,
  mapArchiveWatermarkRow,
  mapChangeEventRow,
  mapDigestRunRow,
  mapEmailOutboxRow,
  mapHomeAssistantOutboxRow,
  mapOpsFacetRow,
  mapOpsSnapshotRow,
  mapReportRunRow,
  mapSnapshotRunRow,
  mapViewerCursorRow,
  mapWebhookDeliveryOccurrenceRow,
  mapWebhookDeliveryRow,
} from "#infrastructure/migration/sqlite-row-mappers";
import {
  asRawRecord,
  emptyTableCounts,
  sqliteTableExists,
  type HubTableCounts,
  type StagedSqliteHandle,
} from "#infrastructure/migration/sqlite-staging";

export const HUB_CUTOVER_STATE_KEY = "hub_sqlite_cutover";

const COMPACT_BATCH_SIZE = 250;
const BLOB_BATCH_SIZE = 25;

/**
 * Streams a SQLite table via `query.iterate()` and flushes fixed-size batches
 * to PostgreSQL so multi-gigabyte legacy databases stay within constant heap.
 */
async function streamTableInBatches<T>(options: {
  readonly db: Database;
  readonly table: string;
  readonly batchSize: number;
  readonly mapRow: (row: Record<string, unknown>) => T;
  readonly insertBatch: (batch: T[]) => Promise<unknown>;
}): Promise<number> {
  const { db, table, batchSize, mapRow, insertBatch } = options;
  if (!sqliteTableExists(db, table)) {
    throw new Error(`Expected SQLite table "${table}" does not exist`);
  }
  let batch: T[] = [];
  let total = 0;
  for (const raw of db.query(`SELECT * FROM "${table}"`).iterate()) {
    batch.push(mapRow(asRawRecord(raw)));
    if (batch.length >= batchSize) {
      await insertBatch(batch);
      total += batch.length;
      batch = [];
    }
  }
  if (batch.length > 0) {
    await insertBatch(batch);
    total += batch.length;
  }
  return total;
}

async function clearTargetTables(prisma: PrismaClient): Promise<void> {
  await prisma.webhookDeliveryOccurrence.deleteMany();
  await prisma.alertOccurrenceLabel.deleteMany();
  await prisma.alertEvent.deleteMany();
  await prisma.homeAssistantOutbox.deleteMany();
  await prisma.emailOutbox.deleteMany();
  await prisma.webhookDelivery.deleteMany();
  await prisma.snapshotRun.deleteMany();
  await prisma.alertOccurrence.deleteMany();
  await prisma.opsSnapshot.deleteMany();
  await prisma.changeEvent.deleteMany();
  await prisma.viewerCursor.deleteMany();
  await prisma.digestRun.deleteMany();
  await prisma.reportRun.deleteMany();
  await prisma.opsFacet.deleteMany();
  await prisma.archivedSpan.deleteMany();
  await prisma.archivedTrace.deleteMany();
  await prisma.archiveWatermark.deleteMany();
}

async function copyAlertTables(
  prisma: PrismaClient,
  db: Database,
  counts: Record<string, number>,
): Promise<void> {
  counts["AlertOccurrence"] = await streamTableInBatches({
    db,
    table: "AlertOccurrence",
    batchSize: COMPACT_BATCH_SIZE,
    mapRow: mapAlertOccurrenceRow,
    insertBatch: (data) => prisma.alertOccurrence.createMany({ data }),
  });
  counts["AlertEvent"] = await streamTableInBatches({
    db,
    table: "AlertEvent",
    batchSize: COMPACT_BATCH_SIZE,
    mapRow: mapAlertEventRow,
    insertBatch: (data) => prisma.alertEvent.createMany({ data }),
  });
  counts["WebhookDelivery"] = await streamTableInBatches({
    db,
    table: "WebhookDelivery",
    batchSize: BLOB_BATCH_SIZE,
    mapRow: mapWebhookDeliveryRow,
    insertBatch: (data) => prisma.webhookDelivery.createMany({ data }),
  });
  counts["AlertOccurrenceLabel"] = await streamTableInBatches({
    db,
    table: "AlertOccurrenceLabel",
    batchSize: COMPACT_BATCH_SIZE,
    mapRow: mapAlertOccurrenceLabelRow,
    insertBatch: (data) => prisma.alertOccurrenceLabel.createMany({ data }),
  });
  counts["WebhookDeliveryOccurrence"] = await streamTableInBatches({
    db,
    table: "WebhookDeliveryOccurrence",
    batchSize: COMPACT_BATCH_SIZE,
    mapRow: mapWebhookDeliveryOccurrenceRow,
    insertBatch: (data) =>
      prisma.webhookDeliveryOccurrence.createMany({ data }),
  });
  counts["SnapshotRun"] = await streamTableInBatches({
    db,
    table: "SnapshotRun",
    batchSize: COMPACT_BATCH_SIZE,
    mapRow: mapSnapshotRunRow,
    insertBatch: (data) => prisma.snapshotRun.createMany({ data }),
  });
  counts["EmailOutbox"] = await streamTableInBatches({
    db,
    table: "EmailOutbox",
    batchSize: BLOB_BATCH_SIZE,
    mapRow: mapEmailOutboxRow,
    insertBatch: (data) => prisma.emailOutbox.createMany({ data }),
  });
  counts["HomeAssistantOutbox"] = await streamTableInBatches({
    db,
    table: "HomeAssistantOutbox",
    batchSize: COMPACT_BATCH_SIZE,
    mapRow: mapHomeAssistantOutboxRow,
    insertBatch: (data) => prisma.homeAssistantOutbox.createMany({ data }),
  });
}

async function copyOpsAndReportTables(
  prisma: PrismaClient,
  db: Database,
  counts: Record<string, number>,
): Promise<void> {
  counts["OpsSnapshot"] = await streamTableInBatches({
    db,
    table: "OpsSnapshot",
    batchSize: BLOB_BATCH_SIZE,
    mapRow: mapOpsSnapshotRow,
    insertBatch: (data) => prisma.opsSnapshot.createMany({ data }),
  });
  counts["ChangeEvent"] = await streamTableInBatches({
    db,
    table: "ChangeEvent",
    batchSize: COMPACT_BATCH_SIZE,
    mapRow: mapChangeEventRow,
    insertBatch: (data) => prisma.changeEvent.createMany({ data }),
  });
  counts["ViewerCursor"] = await streamTableInBatches({
    db,
    table: "ViewerCursor",
    batchSize: COMPACT_BATCH_SIZE,
    mapRow: mapViewerCursorRow,
    insertBatch: (data) => prisma.viewerCursor.createMany({ data }),
  });
  counts["DigestRun"] = await streamTableInBatches({
    db,
    table: "DigestRun",
    batchSize: BLOB_BATCH_SIZE,
    mapRow: mapDigestRunRow,
    insertBatch: (data) => prisma.digestRun.createMany({ data }),
  });
  counts["ReportRun"] = await streamTableInBatches({
    db,
    table: "ReportRun",
    batchSize: BLOB_BATCH_SIZE,
    mapRow: mapReportRunRow,
    insertBatch: (data) => prisma.reportRun.createMany({ data }),
  });
  counts["OpsFacet"] = await streamTableInBatches({
    db,
    table: "OpsFacet",
    batchSize: BLOB_BATCH_SIZE,
    mapRow: mapOpsFacetRow,
    insertBatch: (data) => prisma.opsFacet.createMany({ data }),
  });
}

async function copyTraceTables(
  prisma: PrismaClient,
  db: Database,
  counts: Record<string, number>,
): Promise<void> {
  counts["archived_spans"] = await streamTableInBatches({
    db,
    table: "archived_spans",
    batchSize: COMPACT_BATCH_SIZE,
    mapRow: mapArchivedSpanRow,
    insertBatch: (data) => prisma.archivedSpan.createMany({ data }),
  });
  counts["archived_traces"] = await streamTableInBatches({
    db,
    table: "archived_traces",
    batchSize: COMPACT_BATCH_SIZE,
    mapRow: mapArchivedTraceRow,
    insertBatch: (data) => prisma.archivedTrace.createMany({ data }),
  });
  counts["archive_watermarks"] = await streamTableInBatches({
    db,
    table: "archive_watermarks",
    batchSize: COMPACT_BATCH_SIZE,
    mapRow: mapArchiveWatermarkRow,
    insertBatch: (data) => prisma.archiveWatermark.createMany({ data }),
  });
}

/**
 * Streams every row from the staged SQLite ledger and trace index snapshots
 * into PostgreSQL in bounded batches, preserving exact IDs, nanosecond
 * timestamps, JSON payloads, and trace rollups. Safe to retry: target tables
 * are cleared before copying and the cutover marker is written only after
 * parity verification succeeds.
 */
export async function copySqliteToPostgres(
  prisma: PrismaClient,
  snapshots: {
    readonly ledger: StagedSqliteHandle | null;
    readonly traces: StagedSqliteHandle | null;
  },
): Promise<HubTableCounts> {
  const counts = emptyTableCounts();
  await clearTargetTables(prisma);
  if (snapshots.ledger !== null) {
    await copyAlertTables(prisma, snapshots.ledger.db, counts);
    await copyOpsAndReportTables(prisma, snapshots.ledger.db, counts);
  }
  if (snapshots.traces !== null) {
    await copyTraceTables(prisma, snapshots.traces.db, counts);
  }
  return counts;
}

export async function readCutoverState(
  prisma: PrismaClient,
): Promise<SqliteCutoverState | null> {
  return prisma.sqliteCutoverState.findUnique({
    where: { key: HUB_CUTOVER_STATE_KEY },
  });
}

export async function recordCutoverState(
  prisma: PrismaClient,
  input: {
    readonly status: "completed" | "empty_init";
    readonly completedAtNs: bigint;
    readonly ledgerSourcePath: string | null;
    readonly tracesSourcePath: string | null;
    readonly tableCounts: HubTableCounts;
    readonly parityVerified: boolean;
  },
): Promise<SqliteCutoverState> {
  return prisma.sqliteCutoverState.upsert({
    where: { key: HUB_CUTOVER_STATE_KEY },
    create: {
      key: HUB_CUTOVER_STATE_KEY,
      status: input.status,
      completedAtNs: input.completedAtNs,
      ledgerSourcePath: input.ledgerSourcePath,
      tracesSourcePath: input.tracesSourcePath,
      tableCounts: input.tableCounts,
      parityVerified: input.parityVerified,
    },
    update: {
      status: input.status,
      completedAtNs: input.completedAtNs,
      ledgerSourcePath: input.ledgerSourcePath,
      tracesSourcePath: input.tracesSourcePath,
      tableCounts: input.tableCounts,
      parityVerified: input.parityVerified,
    },
  });
}

export async function readPostgresCounts(
  prisma: PrismaClient,
): Promise<HubTableCounts> {
  const [
    alertOccurrence,
    alertEvent,
    webhookDelivery,
    alertOccurrenceLabel,
    webhookDeliveryOccurrence,
    snapshotRun,
    emailOutbox,
    homeAssistantOutbox,
    opsSnapshot,
    changeEvent,
    viewerCursor,
    digestRun,
    reportRun,
    opsFacet,
    archivedSpans,
    archivedTraces,
    archiveWatermarks,
  ] = await Promise.all([
    prisma.alertOccurrence.count(),
    prisma.alertEvent.count(),
    prisma.webhookDelivery.count(),
    prisma.alertOccurrenceLabel.count(),
    prisma.webhookDeliveryOccurrence.count(),
    prisma.snapshotRun.count(),
    prisma.emailOutbox.count(),
    prisma.homeAssistantOutbox.count(),
    prisma.opsSnapshot.count(),
    prisma.changeEvent.count(),
    prisma.viewerCursor.count(),
    prisma.digestRun.count(),
    prisma.reportRun.count(),
    prisma.opsFacet.count(),
    prisma.archivedSpan.count(),
    prisma.archivedTrace.count(),
    prisma.archiveWatermark.count(),
  ]);
  return {
    AlertOccurrence: alertOccurrence,
    AlertEvent: alertEvent,
    WebhookDelivery: webhookDelivery,
    AlertOccurrenceLabel: alertOccurrenceLabel,
    WebhookDeliveryOccurrence: webhookDeliveryOccurrence,
    SnapshotRun: snapshotRun,
    EmailOutbox: emailOutbox,
    HomeAssistantOutbox: homeAssistantOutbox,
    OpsSnapshot: opsSnapshot,
    ChangeEvent: changeEvent,
    ViewerCursor: viewerCursor,
    DigestRun: digestRun,
    ReportRun: reportRun,
    OpsFacet: opsFacet,
    archived_spans: archivedSpans,
    archived_traces: archivedTraces,
    archive_watermarks: archiveWatermarks,
  };
}
