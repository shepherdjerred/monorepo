import { Database } from "bun:sqlite";
import { chmod, copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";

import { Prisma } from "#generated/prisma/client/index.js";

const LEDGER_TABLES = [
  "AlertOccurrence",
  "AlertEvent",
  "WebhookDelivery",
  "AlertOccurrenceLabel",
  "WebhookDeliveryOccurrence",
  "SnapshotRun",
  "EmailOutbox",
  "HomeAssistantOutbox",
  "OpsSnapshot",
  "ChangeEvent",
  "ViewerCursor",
  "DigestRun",
  "ReportRun",
  "OpsFacet",
] as const;

const TRACE_TABLES = [
  "archived_spans",
  "archived_traces",
  "archive_watermarks",
] as const;

export const ALL_HUB_TABLES = [...LEDGER_TABLES, ...TRACE_TABLES] as const;

export type HubTableName = (typeof ALL_HUB_TABLES)[number];
export type HubTableCounts = Readonly<Record<HubTableName, number>>;

export type StagedSqliteHandle = {
  readonly sourcePath: string;
  readonly stagedPath: string;
  readonly db: Database;
  readonly release: () => Promise<void>;
};

export function emptyTableCounts(): Record<HubTableName, number> {
  return {
    AlertOccurrence: 0,
    AlertEvent: 0,
    WebhookDelivery: 0,
    AlertOccurrenceLabel: 0,
    WebhookDeliveryOccurrence: 0,
    SnapshotRun: 0,
    EmailOutbox: 0,
    HomeAssistantOutbox: 0,
    OpsSnapshot: 0,
    ChangeEvent: 0,
    ViewerCursor: 0,
    DigestRun: 0,
    ReportRun: 0,
    OpsFacet: 0,
    archived_spans: 0,
    archived_traces: 0,
    archive_watermarks: 0,
  };
}

const STAGING_DIR_PREFIX = "hub-sqlite-import-";

/**
 * Removes leftover staging directories from previously killed init-container
 * attempts so retries do not accumulate multi-gigabyte copies in `/tmp`.
 */
export async function cleanupStaleStagingDirs(
  root: string = tmpdir(),
): Promise<number> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(STAGING_DIR_PREFIX)) {
      continue;
    }
    await rm(path.join(root, entry.name), { recursive: true, force: true });
    removed += 1;
  }
  return removed;
}

/**
 * Stages a SQLite file (plus sibling `-wal` / `-shm` files when present) into
 * a private temporary directory, checkpoints any uncheckpointed WAL on the
 * disposable copy, and opens the staged copy read-only with `safeIntegers: true`
 * so 64-bit nanosecond timestamps never lose precision.
 *
 * Returns `null` when `sourcePath` does not exist.
 */
export async function stageAndOpenSqlite(
  sourcePath: string,
): Promise<StagedSqliteHandle | null> {
  if (!(await Bun.file(sourcePath).exists())) {
    return null;
  }
  const stageDir = await mkdtemp(path.join(tmpdir(), STAGING_DIR_PREFIX));
  const baseName = path.basename(sourcePath);
  const stagedPath = path.join(stageDir, baseName);
  try {
    for (const suffix of ["", "-wal", "-shm"] as const) {
      const src = `${sourcePath}${suffix}`;
      if (suffix !== "" && !(await Bun.file(src).exists())) continue;
      const dst = `${stagedPath}${suffix}`;
      await copyFile(src, dst);
      await chmod(dst, 0o600);
    }
    if (await Bun.file(`${stagedPath}-wal`).exists()) {
      const recovery = new Database(stagedPath);
      try {
        recovery.run("PRAGMA wal_checkpoint(TRUNCATE);");
      } finally {
        recovery.close(false);
      }
    }
    const db = new Database(stagedPath, { readonly: true, safeIntegers: true });
    let released = false;
    const release = async (): Promise<void> => {
      if (released) return;
      released = true;
      db.close(false);
      await rm(stageDir, { recursive: true, force: true });
    };
    return { sourcePath, stagedPath, db, release };
  } catch (error) {
    await rm(stageDir, { recursive: true, force: true });
    throw error;
  }
}

export function sqliteTableExists(db: Database, tableName: string): boolean {
  const row = db
    .query<{ name: string }, [string]>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
    .get(tableName);
  return row !== null;
}

export function readSqliteRowCount(db: Database, tableName: string): number {
  if (!sqliteTableExists(db, tableName)) {
    throw new Error(`Expected SQLite table "${tableName}" does not exist`);
  }
  const row = db
    .query<{ count: bigint | number }, []>(
      `SELECT COUNT(*) AS count FROM "${tableName}"`,
    )
    .get();
  if (row === null) {
    throw new Error(`Failed to count rows in SQLite table "${tableName}"`);
  }
  return Number(row.count);
}

const RawRecordSchema = z.record(z.string(), z.unknown());

export function asRawRecord(raw: unknown): Record<string, unknown> {
  return RawRecordSchema.parse(raw);
}

export function readRequiredString(
  row: Record<string, unknown>,
  field: string,
): string {
  const value = row[field];
  if (typeof value !== "string") {
    throw new TypeError(`Expected string for "${field}", got ${typeof value}`);
  }
  return value;
}

export function readNullableString(
  row: Record<string, unknown>,
  field: string,
): string | null {
  const value = row[field];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new TypeError(
      `Expected string|null for "${field}", got ${typeof value}`,
    );
  }
  return value;
}

export function readRequiredBigInt(
  row: Record<string, unknown>,
  field: string,
): bigint {
  const value = row[field];
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return BigInt(value);
  }
  if (typeof value === "string" && /^-?\d+$/u.test(value)) {
    return BigInt(value);
  }
  throw new TypeError(`Expected bigint for "${field}", got ${String(value)}`);
}

export function readNullableBigInt(
  row: Record<string, unknown>,
  field: string,
): bigint | null {
  const value = row[field];
  if (value === null || value === undefined) return null;
  return readRequiredBigInt(row, field);
}

export function readRequiredInt(
  row: Record<string, unknown>,
  field: string,
): number {
  const big = readRequiredBigInt(row, field);
  const num = Number(big);
  if (!Number.isSafeInteger(num)) {
    throw new TypeError(
      `Integer out of safe range for "${field}": ${String(big)}`,
    );
  }
  return num;
}

export function readNullableInt(
  row: Record<string, unknown>,
  field: string,
): number | null {
  const value = row[field];
  if (value === null || value === undefined) return null;
  return readRequiredInt(row, field);
}

export function readRequiredBool(
  row: Record<string, unknown>,
  field: string,
): boolean {
  const value = row[field];
  if (typeof value === "boolean") return value;
  if (typeof value === "bigint") return value !== 0n;
  if (typeof value === "number") return value !== 0;
  throw new TypeError(`Expected boolean for "${field}", got ${String(value)}`);
}

export function readNullableBool(
  row: Record<string, unknown>,
  field: string,
): boolean | null {
  const value = row[field];
  if (value === null || value === undefined) return null;
  return readRequiredBool(row, field);
}

const JsonPrimitiveSchema = z.union([z.string(), z.number(), z.boolean()]);
const InputJsonValueSchema: z.ZodType<Prisma.InputJsonValue> = z.lazy(() =>
  z.union([
    JsonPrimitiveSchema,
    z.array(z.union([InputJsonValueSchema, z.null()])),
    z.record(z.string(), z.union([InputJsonValueSchema, z.null()])),
  ]),
);

export function parseSqliteJson(
  row: Record<string, unknown>,
  field: string,
): Prisma.InputJsonValue {
  const value = row[field];
  const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
  return InputJsonValueSchema.parse(parsed);
}

export function parseNullableSqliteJson(
  row: Record<string, unknown>,
  field: string,
): Prisma.InputJsonValue | typeof Prisma.DbNull {
  const value = row[field];
  if (value === null || value === undefined) return Prisma.DbNull;
  const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
  if (parsed === null) return Prisma.DbNull;
  return InputJsonValueSchema.parse(parsed);
}

const StringArraySchema = z.array(z.string());

export function parseSqliteStringArray(
  row: Record<string, unknown>,
  field: string,
): string[] {
  const raw = readRequiredString(row, field);
  return StringArraySchema.parse(JSON.parse(raw));
}

export function readSqliteCounts(snapshots: {
  readonly ledger: StagedSqliteHandle | null;
  readonly traces: StagedSqliteHandle | null;
}): HubTableCounts {
  const counts = emptyTableCounts();
  if (snapshots.ledger !== null) {
    for (const table of LEDGER_TABLES) {
      counts[table] = readSqliteRowCount(snapshots.ledger.db, table);
    }
  }
  if (snapshots.traces !== null) {
    for (const table of TRACE_TABLES) {
      counts[table] = readSqliteRowCount(snapshots.traces.db, table);
    }
  }
  return counts;
}
