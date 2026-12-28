import type { Database } from "bun:sqlite";
import { canonicalJson } from "@shepherdjerred/ops-model/encoding/canonical-json.ts";

import { Prisma, type PrismaClient } from "#generated/prisma/client/index.js";
import {
  mapAlertEventRow,
  mapAlertOccurrenceLabelRow,
  mapAlertOccurrenceRow,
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
  readSqliteRowCount,
  type HubTableName,
} from "#infrastructure/migration/sqlite-staging";

const SAMPLE_SLICE = 25;

function normalizeForParity(value: unknown): unknown {
  if (value === Prisma.DbNull || value === Prisma.JsonNull) {
    return null;
  }
  if (typeof value === "bigint") {
    return `${String(value)}n`;
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeForParity(item));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, normalizeForParity(v)]),
    );
  }
  return value;
}

export function assertParityEqual(
  label: string,
  actual: unknown,
  expected: unknown,
): void {
  const left = canonicalJson(normalizeForParity(actual));
  const right = canonicalJson(normalizeForParity(expected));
  if (left !== right) {
    throw new Error(
      `Parity mismatch at ${label}: postgres=${left.slice(0, 400)} sqlite=${right.slice(0, 400)}`,
    );
  }
}

function sampleIndices(total: number): number[] {
  if (total <= SAMPLE_SLICE * 3) {
    return Array.from({ length: total }, (_, index) => index);
  }
  const indices = new Set<number>();
  for (let i = 0; i < SAMPLE_SLICE; i += 1) indices.add(i);
  const midStart = Math.floor((total - SAMPLE_SLICE) / 2);
  for (let i = 0; i < SAMPLE_SLICE; i += 1) indices.add(midStart + i);
  for (let i = total - SAMPLE_SLICE; i < total; i += 1) indices.add(i);
  return [...indices].toSorted((a, b) => a - b);
}

function sampleSqliteRows(
  db: Database,
  table: string,
  orderBy: string,
): Record<string, unknown>[] {
  const total = readSqliteRowCount(db, table);
  if (total === 0) return [];
  if (total <= SAMPLE_SLICE * 3) {
    return db
      .query(`SELECT * FROM "${table}" ORDER BY ${orderBy} LIMIT ?`)
      .all(SAMPLE_SLICE * 3)
      .map((raw) => asRawRecord(raw));
  }
  const stmt = db.query(
    `SELECT * FROM "${table}" ORDER BY ${orderBy} LIMIT 1 OFFSET ?`,
  );
  return sampleIndices(total).map((offset) => {
    const row = stmt.get(offset);
    if (row === null) {
      throw new Error(
        `Missing sampled row at offset ${String(offset)} in ${table}`,
      );
    }
    return asRawRecord(row);
  });
}

async function spotCheckTable<TMapped>(options: {
  readonly db: Database;
  readonly table: HubTableName;
  readonly orderBy: string;
  readonly mapRow: (row: Record<string, unknown>) => TMapped;
  readonly keyLabel: (mapped: TMapped) => string;
  readonly fetchPg: (mapped: TMapped) => Promise<unknown>;
  readonly checked: Record<HubTableName, number>;
}): Promise<void> {
  for (const row of sampleSqliteRows(
    options.db,
    options.table,
    options.orderBy,
  )) {
    const expected = options.mapRow(row);
    const actual = await options.fetchPg(expected);
    assertParityEqual(
      `${options.table}[${options.keyLabel(expected)}]`,
      actual,
      expected,
    );
    options.checked[options.table] += 1;
  }
}

export async function spotCheckAlertTables(
  prisma: PrismaClient,
  db: Database,
  checked: Record<HubTableName, number>,
): Promise<void> {
  await spotCheckTable({
    db,
    table: "AlertOccurrence",
    orderBy: '"id" ASC',
    mapRow: mapAlertOccurrenceRow,
    keyLabel: (r) => r.id,
    fetchPg: (r) => prisma.alertOccurrence.findUnique({ where: { id: r.id } }),
    checked,
  });
  await spotCheckTable({
    db,
    table: "AlertEvent",
    orderBy: '"id" ASC',
    mapRow: mapAlertEventRow,
    keyLabel: (r) => r.id,
    fetchPg: (r) => prisma.alertEvent.findUnique({ where: { id: r.id } }),
    checked,
  });
  await spotCheckTable({
    db,
    table: "WebhookDelivery",
    orderBy: '"id" ASC',
    mapRow: mapWebhookDeliveryRow,
    keyLabel: (r) => r.id,
    fetchPg: (r) => prisma.webhookDelivery.findUnique({ where: { id: r.id } }),
    checked,
  });
  await spotCheckTable({
    db,
    table: "AlertOccurrenceLabel",
    orderBy: '"occurrenceId" ASC, "key" ASC',
    mapRow: mapAlertOccurrenceLabelRow,
    keyLabel: (r) => `${r.occurrenceId}:${r.key}`,
    fetchPg: (r) =>
      prisma.alertOccurrenceLabel.findUnique({
        where: {
          occurrenceId_key: { occurrenceId: r.occurrenceId, key: r.key },
        },
      }),
    checked,
  });
  await spotCheckTable({
    db,
    table: "WebhookDeliveryOccurrence",
    orderBy: '"deliveryId" ASC, "occurrenceId" ASC',
    mapRow: mapWebhookDeliveryOccurrenceRow,
    keyLabel: (r) => `${r.deliveryId}:${r.occurrenceId}`,
    fetchPg: (r) =>
      prisma.webhookDeliveryOccurrence.findUnique({
        where: {
          deliveryId_occurrenceId: {
            deliveryId: r.deliveryId,
            occurrenceId: r.occurrenceId,
          },
        },
      }),
    checked,
  });
  await spotCheckTable({
    db,
    table: "SnapshotRun",
    orderBy: '"id" ASC',
    mapRow: mapSnapshotRunRow,
    keyLabel: (r) => r.id,
    fetchPg: (r) => prisma.snapshotRun.findUnique({ where: { id: r.id } }),
    checked,
  });
  await spotCheckTable({
    db,
    table: "EmailOutbox",
    orderBy: '"id" ASC',
    mapRow: mapEmailOutboxRow,
    keyLabel: (r) => r.id,
    fetchPg: (r) => prisma.emailOutbox.findUnique({ where: { id: r.id } }),
    checked,
  });
  await spotCheckTable({
    db,
    table: "HomeAssistantOutbox",
    orderBy: '"id" ASC',
    mapRow: mapHomeAssistantOutboxRow,
    keyLabel: (r) => r.id,
    fetchPg: (r) =>
      prisma.homeAssistantOutbox.findUnique({ where: { id: r.id } }),
    checked,
  });
}

export async function spotCheckOpsAndReportTables(
  prisma: PrismaClient,
  db: Database,
  checked: Record<HubTableName, number>,
): Promise<void> {
  await spotCheckTable({
    db,
    table: "OpsSnapshot",
    orderBy: '"id" ASC',
    mapRow: mapOpsSnapshotRow,
    keyLabel: (r) => r.id,
    fetchPg: (r) => prisma.opsSnapshot.findUnique({ where: { id: r.id } }),
    checked,
  });
  await spotCheckTable({
    db,
    table: "ChangeEvent",
    orderBy: '"id" ASC',
    mapRow: mapChangeEventRow,
    keyLabel: (r) => r.id,
    fetchPg: (r) => prisma.changeEvent.findUnique({ where: { id: r.id } }),
    checked,
  });
  await spotCheckTable({
    db,
    table: "ViewerCursor",
    orderBy: '"consumer" ASC',
    mapRow: mapViewerCursorRow,
    keyLabel: (r) => r.consumer,
    fetchPg: (r) =>
      prisma.viewerCursor.findUnique({ where: { consumer: r.consumer } }),
    checked,
  });
  await spotCheckTable({
    db,
    table: "DigestRun",
    orderBy: '"id" ASC',
    mapRow: mapDigestRunRow,
    keyLabel: (r) => r.id,
    fetchPg: (r) => prisma.digestRun.findUnique({ where: { id: r.id } }),
    checked,
  });
  await spotCheckTable({
    db,
    table: "ReportRun",
    orderBy: '"id" ASC',
    mapRow: mapReportRunRow,
    keyLabel: (r) => r.id,
    fetchPg: (r) => prisma.reportRun.findUnique({ where: { id: r.id } }),
    checked,
  });
  await spotCheckTable({
    db,
    table: "OpsFacet",
    orderBy: '"key" ASC',
    mapRow: mapOpsFacetRow,
    keyLabel: (r) => r.key,
    fetchPg: (r) => prisma.opsFacet.findUnique({ where: { key: r.key } }),
    checked,
  });
}
