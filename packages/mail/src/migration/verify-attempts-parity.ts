import { createHash, type Hash } from "node:crypto";
import type { PrismaClient } from "#generated/prisma/client.ts";
import type { DeliveryAttemptRow } from "@shepherdjerred/mail/server/schema.ts";
import type { MailSqliteSnapshot, MailTable } from "./sqlite-to-postgres.ts";

const VERIFY_ATTEMPT_BATCH = 500;

export type TableParitySummary = {
  readonly table: MailTable;
  readonly sqliteRows: number;
  readonly postgresRows: number;
  readonly sqliteSha256: string;
  readonly postgresSha256: string;
  readonly rowsEqual: boolean;
  readonly mismatches: readonly string[];
};

type CanonicalAttemptRecord = {
  readonly id: number;
  readonly messageId: string;
  readonly attemptNumber: number;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly outcome: string;
  readonly smtpCode: number | null;
  readonly smtpResponse: string | null;
  readonly error: string | null;
};

export function feedJsonHash(hash: Hash, record: unknown): void {
  hash.update(JSON.stringify(record));
  hash.update("\n");
}

function canonicalizeSqliteAttempt(
  row: DeliveryAttemptRow,
): CanonicalAttemptRecord {
  return {
    id: row.id,
    messageId: row.message_id,
    attemptNumber: row.attempt_number,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
    outcome: row.outcome,
    smtpCode: row.smtp_code,
    smtpResponse: row.smtp_response,
    error: row.error,
  };
}

async function recordExtraPostgresAttempts(options: {
  readonly prisma: PrismaClient;
  readonly seenIds: ReadonlySet<number>;
  readonly pgHash: Hash;
  readonly mismatches: string[];
}): Promise<number> {
  const { prisma, seenIds, pgHash, mismatches } = options;
  const allPgIds = await prisma.deliveryAttempt.findMany({
    select: { id: true },
    orderBy: { id: "asc" },
  });
  const extraIds = allPgIds
    .map((row) => row.id)
    .filter((id) => !seenIds.has(id));
  for (let i = 0; i < extraIds.length; i += VERIFY_ATTEMPT_BATCH) {
    const slice = extraIds.slice(i, i + VERIFY_ATTEMPT_BATCH);
    const rows = await prisma.deliveryAttempt.findMany({
      where: { id: { in: slice } },
      orderBy: { id: "asc" },
    });
    for (const row of rows) {
      feedJsonHash(pgHash, {
        id: row.id,
        messageId: row.messageId,
        attemptNumber: row.attemptNumber,
        startedAt: row.startedAt,
        finishedAt: row.finishedAt,
        durationMs: row.durationMs,
        outcome: row.outcome,
        smtpCode: row.smtpCode,
        smtpResponse: row.smtpResponse,
        error: row.error,
      });
      mismatches.push(`delivery_attempts:extra-in-postgres:${String(row.id)}`);
    }
  }
  return extraIds.length;
}

export async function compareDeliveryAttemptsTable(
  snapshot: MailSqliteSnapshot,
  prisma: PrismaClient,
): Promise<TableParitySummary> {
  const page = snapshot.db.query<DeliveryAttemptRow, [number, number]>(
    "SELECT * FROM delivery_attempts WHERE id > ? ORDER BY id ASC LIMIT ?",
  );
  const sqliteHash = createHash("sha256");
  const pgHash = createHash("sha256");
  const seenSqliteIds = new Set<number>();
  const mismatches: string[] = [];

  let sqliteRows = 0;
  let matchedPgRows = 0;
  let afterId = 0;

  for (;;) {
    const batch = page.all(afterId, VERIFY_ATTEMPT_BATCH);
    const last = batch.at(-1);
    if (last === undefined) break;

    const batchIds = batch.map((row) => row.id);
    const pgBatch = await prisma.deliveryAttempt.findMany({
      where: { id: { in: batchIds } },
    });
    const pgById = new Map(pgBatch.map((row) => [row.id, row]));

    for (const sqliteRow of batch) {
      const left = canonicalizeSqliteAttempt(sqliteRow);
      seenSqliteIds.add(left.id);
      sqliteRows += 1;
      feedJsonHash(sqliteHash, left);

      const pgRow = pgById.get(left.id);
      if (pgRow === undefined) {
        mismatches.push(
          `delivery_attempts:missing-in-postgres:${String(left.id)}`,
        );
        continue;
      }
      const right: CanonicalAttemptRecord = {
        id: pgRow.id,
        messageId: pgRow.messageId,
        attemptNumber: pgRow.attemptNumber,
        startedAt: pgRow.startedAt,
        finishedAt: pgRow.finishedAt,
        durationMs: pgRow.durationMs,
        outcome: pgRow.outcome,
        smtpCode: pgRow.smtpCode,
        smtpResponse: pgRow.smtpResponse,
        error: pgRow.error,
      };
      matchedPgRows += 1;
      feedJsonHash(pgHash, right);
      if (!Bun.deepEquals(left, right, true)) {
        mismatches.push(`delivery_attempts:row-mismatch:${String(left.id)}`);
      }
    }
    afterId = last.id;
  }

  const totalPgCount = await prisma.deliveryAttempt.count();
  const extraPgRows =
    totalPgCount === matchedPgRows
      ? 0
      : await recordExtraPostgresAttempts({
          prisma,
          seenIds: seenSqliteIds,
          pgHash,
          mismatches,
        });

  const postgresRows = matchedPgRows + extraPgRows;
  const sqliteSha256 = sqliteHash.digest("hex");
  const postgresSha256 = pgHash.digest("hex");

  return {
    table: "delivery_attempts",
    sqliteRows,
    postgresRows,
    sqliteSha256,
    postgresSha256,
    rowsEqual:
      sqliteRows === postgresRows &&
      sqliteSha256 === postgresSha256 &&
      mismatches.length === 0,
    mismatches,
  };
}
