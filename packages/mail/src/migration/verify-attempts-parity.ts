import type { PrismaClient } from "#generated/prisma/client.ts";
import type { DeliveryAttemptRow } from "@shepherdjerred/mail/server/schema.ts";
import type { MailSqliteSnapshot, MailTable } from "./sqlite-to-postgres.ts";
import {
  createStreamingTableHasher,
  forEachKeysetBatch,
  forEachUnseenPrismaRows,
  type StreamingTableHasher,
} from "./streaming-parity.ts";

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
  readonly pgHash: StreamingTableHasher;
  readonly mismatches: string[];
}): Promise<number> {
  const { prisma, seenIds, pgHash, mismatches } = options;
  return await forEachUnseenPrismaRows({
    idScanBatchSize: VERIFY_ATTEMPT_BATCH,
    rowFetchBatchSize: VERIFY_ATTEMPT_BATCH,
    seenIds,
    findIdPage: (args) =>
      prisma.deliveryAttempt.findMany({ ...args, take: args.take }),
    findRowsByIds: (args) =>
      prisma.deliveryAttempt.findMany({ ...args, take: args.take }),
    onRow: (row) => {
      pgHash.feedJson({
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
    },
  });
}

export async function compareDeliveryAttemptsTable(
  snapshot: MailSqliteSnapshot,
  prisma: PrismaClient,
): Promise<TableParitySummary> {
  const page = snapshot.db.query<DeliveryAttemptRow, [number, number]>(
    "SELECT * FROM delivery_attempts WHERE id > ? ORDER BY id ASC LIMIT ?",
  );
  const sqliteHash = createStreamingTableHasher();
  const pgHash = createStreamingTableHasher();
  const seenSqliteIds = new Set<number>();
  const mismatches: string[] = [];

  let matchedPgRows = 0;

  await forEachKeysetBatch({
    batchSize: VERIFY_ATTEMPT_BATCH,
    fetchPage: (cursor: number | undefined, limit) =>
      page.all(cursor ?? 0, limit),
    getCursor: (row) => row.id,
    onBatch: async (batch) => {
      const batchIds = batch.map((row) => row.id);
      const pgBatch = await prisma.deliveryAttempt.findMany({
        where: { id: { in: batchIds } },
        take: batchIds.length,
      });
      const pgById = new Map(pgBatch.map((row) => [row.id, row]));

      for (const sqliteRow of batch) {
        const left = canonicalizeSqliteAttempt(sqliteRow);
        seenSqliteIds.add(left.id);
        sqliteHash.feedJson(left);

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
        pgHash.feedJson(right);
        if (!Bun.deepEquals(left, right, true)) {
          mismatches.push(`delivery_attempts:row-mismatch:${String(left.id)}`);
        }
      }
    },
  });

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

  const sqliteRows = sqliteHash.count();
  const postgresRows = matchedPgRows + extraPgRows;
  const sqliteSha256 = sqliteHash.digestHex();
  const postgresSha256 = pgHash.digestHex();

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
