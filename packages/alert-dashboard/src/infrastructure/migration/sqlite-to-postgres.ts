import type { Database } from "bun:sqlite";

import type {
  Prisma,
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

const BATCH_SIZE = 250;
const COPY_TRANSACTION_OPTIONS = {
  maxWait: 60_000,
  timeout: 10 * 60_000,
} as const;

async function insertInBatches<T>(
  rows: readonly T[],
  insertBatch: (batch: T[]) => Promise<unknown>,
): Promise<number> {
  for (let offset = 0; offset < rows.length; offset += BATCH_SIZE) {
    const batch = rows.slice(offset, offset + BATCH_SIZE);
    await insertBatch([...batch]);
  }
  return rows.length;
}

function selectAll(db: Database, table: string): Record<string, unknown>[] {
  if (!sqliteTableExists(db, table)) {
    throw new Error(`Expected SQLite table "${table}" does not exist`);
  }
  return db
    .query(`SELECT * FROM "${table}"`)
    .all()
    .map((raw) => asRawRecord(raw));
}

async function clearTargetTables(tx: Prisma.TransactionClient): Promise<void> {
  await tx.webhookDeliveryOccurrence.deleteMany();
  await tx.alertOccurrenceLabel.deleteMany();
  await tx.alertEvent.deleteMany();
  await tx.homeAssistantOutbox.deleteMany();
  await tx.emailOutbox.deleteMany();
  await tx.webhookDelivery.deleteMany();
  await tx.snapshotRun.deleteMany();
  await tx.alertOccurrence.deleteMany();
  await tx.opsSnapshot.deleteMany();
  await tx.changeEvent.deleteMany();
  await tx.viewerCursor.deleteMany();
  await tx.digestRun.deleteMany();
  await tx.reportRun.deleteMany();
  await tx.opsFacet.deleteMany();
  await tx.archivedSpan.deleteMany();
  await tx.archivedTrace.deleteMany();
  await tx.archiveWatermark.deleteMany();
}

async function copyAlertTables(
  tx: Prisma.TransactionClient,
  db: Database,
  counts: Record<string, number>,
): Promise<void> {
  counts["AlertOccurrence"] = await insertInBatches(
    selectAll(db, "AlertOccurrence").map((row) => mapAlertOccurrenceRow(row)),
    (data) => tx.alertOccurrence.createMany({ data }),
  );
  counts["AlertEvent"] = await insertInBatches(
    selectAll(db, "AlertEvent").map((row) => mapAlertEventRow(row)),
    (data) => tx.alertEvent.createMany({ data }),
  );
  counts["WebhookDelivery"] = await insertInBatches(
    selectAll(db, "WebhookDelivery").map((row) => mapWebhookDeliveryRow(row)),
    (data) => tx.webhookDelivery.createMany({ data }),
  );
  counts["AlertOccurrenceLabel"] = await insertInBatches(
    selectAll(db, "AlertOccurrenceLabel").map((row) =>
      mapAlertOccurrenceLabelRow(row),
    ),
    (data) => tx.alertOccurrenceLabel.createMany({ data }),
  );
  counts["WebhookDeliveryOccurrence"] = await insertInBatches(
    selectAll(db, "WebhookDeliveryOccurrence").map((row) =>
      mapWebhookDeliveryOccurrenceRow(row),
    ),
    (data) => tx.webhookDeliveryOccurrence.createMany({ data }),
  );
  counts["SnapshotRun"] = await insertInBatches(
    selectAll(db, "SnapshotRun").map((row) => mapSnapshotRunRow(row)),
    (data) => tx.snapshotRun.createMany({ data }),
  );
  counts["EmailOutbox"] = await insertInBatches(
    selectAll(db, "EmailOutbox").map((row) => mapEmailOutboxRow(row)),
    (data) => tx.emailOutbox.createMany({ data }),
  );
  counts["HomeAssistantOutbox"] = await insertInBatches(
    selectAll(db, "HomeAssistantOutbox").map((row) =>
      mapHomeAssistantOutboxRow(row),
    ),
    (data) => tx.homeAssistantOutbox.createMany({ data }),
  );
}

async function copyOpsAndReportTables(
  tx: Prisma.TransactionClient,
  db: Database,
  counts: Record<string, number>,
): Promise<void> {
  counts["OpsSnapshot"] = await insertInBatches(
    selectAll(db, "OpsSnapshot").map((row) => mapOpsSnapshotRow(row)),
    (data) => tx.opsSnapshot.createMany({ data }),
  );
  counts["ChangeEvent"] = await insertInBatches(
    selectAll(db, "ChangeEvent").map((row) => mapChangeEventRow(row)),
    (data) => tx.changeEvent.createMany({ data }),
  );
  counts["ViewerCursor"] = await insertInBatches(
    selectAll(db, "ViewerCursor").map((row) => mapViewerCursorRow(row)),
    (data) => tx.viewerCursor.createMany({ data }),
  );
  counts["DigestRun"] = await insertInBatches(
    selectAll(db, "DigestRun").map((row) => mapDigestRunRow(row)),
    (data) => tx.digestRun.createMany({ data }),
  );
  counts["ReportRun"] = await insertInBatches(
    selectAll(db, "ReportRun").map((row) => mapReportRunRow(row)),
    (data) => tx.reportRun.createMany({ data }),
  );
  counts["OpsFacet"] = await insertInBatches(
    selectAll(db, "OpsFacet").map((row) => mapOpsFacetRow(row)),
    (data) => tx.opsFacet.createMany({ data }),
  );
}

async function copyTraceTables(
  tx: Prisma.TransactionClient,
  db: Database,
  counts: Record<string, number>,
): Promise<void> {
  counts["archived_spans"] = await insertInBatches(
    selectAll(db, "archived_spans").map((row) => mapArchivedSpanRow(row)),
    (data) => tx.archivedSpan.createMany({ data }),
  );
  counts["archived_traces"] = await insertInBatches(
    selectAll(db, "archived_traces").map((row) => mapArchivedTraceRow(row)),
    (data) => tx.archivedTrace.createMany({ data }),
  );
  counts["archive_watermarks"] = await insertInBatches(
    selectAll(db, "archive_watermarks").map((row) =>
      mapArchiveWatermarkRow(row),
    ),
    (data) => tx.archiveWatermark.createMany({ data }),
  );
}

/**
 * Copies every row from the staged SQLite ledger and trace index snapshots into
 * PostgreSQL in one transaction, preserving exact IDs, nanosecond timestamps,
 * JSON payloads, and trace rollups.
 */
export async function copySqliteToPostgres(
  prisma: PrismaClient,
  snapshots: {
    readonly ledger: StagedSqliteHandle | null;
    readonly traces: StagedSqliteHandle | null;
  },
): Promise<HubTableCounts> {
  const counts = emptyTableCounts();
  await prisma.$transaction(async (tx) => {
    await clearTargetTables(tx);
    if (snapshots.ledger !== null) {
      await copyAlertTables(tx, snapshots.ledger.db, counts);
      await copyOpsAndReportTables(tx, snapshots.ledger.db, counts);
    }
    if (snapshots.traces !== null) {
      await copyTraceTables(tx, snapshots.traces.db, counts);
    }
  }, COPY_TRANSACTION_OPTIONS);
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
