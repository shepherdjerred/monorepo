import { createHash } from "node:crypto";
import type { PrismaClient } from "#generated/prisma/client.ts";
import type { MessageRow } from "@shepherdjerred/mail/server/schema.ts";
import type { MailRepository } from "@shepherdjerred/mail/server/store-types.ts";
import type { PrismaMessageFields } from "@shepherdjerred/mail/server/postgres/sql.ts";
import type { MailSqliteSnapshot } from "./sqlite-to-postgres.ts";
import {
  createStreamingTableHasher,
  forEachKeysetBatch,
  forEachUnseenPrismaRows,
  type StreamingTableHasher,
} from "./streaming-parity.ts";
import {
  compareDeliveryAttemptsTable,
  type TableParitySummary,
} from "./verify-attempts-parity.ts";
import {
  compareReadPaths,
  type ReadPathParitySummary,
} from "./verify-read-paths.ts";

const VERIFY_MESSAGE_BATCH = 50;
const EXTRA_ID_SCAN_BATCH = 500;

export type RawMimeParitySummary = {
  readonly messageCount: number;
  readonly totalBytes: number;
  readonly sqliteSha256: string;
  readonly postgresSha256: string;
  readonly allBytesEqual: boolean;
  readonly mismatches: readonly string[];
};

export type MailVerificationReport = {
  readonly ok: boolean;
  readonly tables: readonly TableParitySummary[];
  readonly rawMime: RawMimeParitySummary;
  readonly readPaths: ReadPathParitySummary;
};

type CanonicalMessageRecord = PrismaMessageFields & {
  readonly claimedAt: string | null;
  readonly rawMimeSha256: string;
  readonly rawMimeLength: number;
};

function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function canonicalMessageFromParts(
  base: Omit<CanonicalMessageRecord, "rawMimeSha256" | "rawMimeLength">,
  rawBytes: Uint8Array,
): {
  readonly record: CanonicalMessageRecord;
  readonly rawBytes: Uint8Array;
} {
  return {
    rawBytes,
    record: {
      ...base,
      rawMimeSha256: sha256Bytes(rawBytes),
      rawMimeLength: rawBytes.byteLength,
    },
  };
}

function canonicalizeSqliteMessage(row: MessageRow) {
  return canonicalMessageFromParts(
    {
      id: row.id,
      clientId: row.client_id,
      protocol: row.protocol,
      idempotencyKey: row.idempotency_key,
      rfcMessageId: row.rfc_message_id,
      mailFrom: row.mail_from,
      rcptToJson: row.rcpt_to_json,
      fromHeader: row.from_header,
      toHeader: row.to_header,
      subject: row.subject,
      tag: row.tag,
      plainBody: row.plain_body,
      htmlBody: row.html_body,
      headersJson: row.headers_json,
      sizeBytes: row.size_bytes,
      status: row.status,
      attemptCount: row.attempt_count,
      nextAttemptAt: row.next_attempt_at,
      claimedAt: row.claimed_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      sentAt: row.sent_at,
      failedAt: row.failed_at,
      lastSmtpCode: row.last_smtp_code,
      lastSmtpResponse: row.last_smtp_response,
      lastError: row.last_error,
    },
    new Uint8Array(row.raw_mime),
  );
}

async function recordExtraPostgresMessages(options: {
  readonly prisma: PrismaClient;
  readonly seenIds: ReadonlySet<string>;
  readonly pgRowHash: StreamingTableHasher;
  readonly pgRawHash: StreamingTableHasher;
  readonly tableMismatches: string[];
  readonly rawMismatches: string[];
}): Promise<number> {
  const {
    prisma,
    seenIds,
    pgRowHash,
    pgRawHash,
    tableMismatches,
    rawMismatches,
  } = options;
  return await forEachUnseenPrismaRows({
    idScanBatchSize: EXTRA_ID_SCAN_BATCH,
    rowFetchBatchSize: VERIFY_MESSAGE_BATCH,
    seenIds,
    findIdPage: (args) => prisma.message.findMany({ ...args, take: args.take }),
    findRowsByIds: (args) =>
      prisma.message.findMany({ ...args, take: args.take }),
    onRow: ({ rawMime, ...rest }) => {
      const right = canonicalMessageFromParts(rest, new Uint8Array(rawMime));
      pgRowHash.feedJson(right.record);
      pgRawHash.feedBytes(right.record.id, right.rawBytes);
      tableMismatches.push(`messages:extra-in-postgres:${right.record.id}`);
      rawMismatches.push(`raw_mime:extra-in-postgres:${right.record.id}`);
    },
  });
}

type MessageCompareState = {
  readonly sqliteRowHash: StreamingTableHasher;
  readonly pgRowHash: StreamingTableHasher;
  readonly sqliteRawHash: StreamingTableHasher;
  readonly pgRawHash: StreamingTableHasher;
  readonly seenSqliteIds: Set<string>;
  readonly tableMismatches: string[];
  readonly rawMismatches: string[];
  matchedPgRows: number;
};

async function compareMessageBatch(
  batch: readonly MessageRow[],
  prisma: PrismaClient,
  state: MessageCompareState,
): Promise<void> {
  const batchIds = batch.map((row) => row.id);
  const pgBatch = await prisma.message.findMany({
    where: { id: { in: batchIds } },
    take: batchIds.length,
  });
  const pgById = new Map(pgBatch.map((row) => [row.id, row]));

  for (const sqliteRow of batch) {
    const left = canonicalizeSqliteMessage(sqliteRow);
    state.seenSqliteIds.add(left.record.id);
    state.sqliteRowHash.feedJson(left.record);
    state.sqliteRawHash.feedBytes(left.record.id, left.rawBytes);

    const pgRow = pgById.get(left.record.id);
    if (pgRow === undefined) {
      state.tableMismatches.push(
        `messages:missing-in-postgres:${left.record.id}`,
      );
      state.rawMismatches.push(
        `raw_mime:missing-in-postgres:${left.record.id}`,
      );
      continue;
    }
    const { rawMime, ...rest } = pgRow;
    const right = canonicalMessageFromParts(rest, new Uint8Array(rawMime));
    state.matchedPgRows += 1;
    state.pgRowHash.feedJson(right.record);
    state.pgRawHash.feedBytes(right.record.id, right.rawBytes);

    if (!Bun.deepEquals(left.record, right.record, true)) {
      state.tableMismatches.push(`messages:row-mismatch:${left.record.id}`);
    }
    if (left.record.rawMimeSha256 !== right.record.rawMimeSha256) {
      state.rawMismatches.push(`raw_mime:sha256-mismatch:${left.record.id}`);
    }
  }
}

async function compareMessagesTable(
  snapshot: MailSqliteSnapshot,
  prisma: PrismaClient,
): Promise<{
  readonly table: TableParitySummary;
  readonly rawMime: RawMimeParitySummary;
}> {
  const firstPage = snapshot.db.query<MessageRow, [number]>(
    "SELECT * FROM messages ORDER BY id ASC LIMIT ?",
  );
  const nextPage = snapshot.db.query<MessageRow, [string, number]>(
    "SELECT * FROM messages WHERE id > ? ORDER BY id ASC LIMIT ?",
  );

  const state: MessageCompareState = {
    sqliteRowHash: createStreamingTableHasher(),
    pgRowHash: createStreamingTableHasher(),
    sqliteRawHash: createStreamingTableHasher(),
    pgRawHash: createStreamingTableHasher(),
    seenSqliteIds: new Set<string>(),
    tableMismatches: [],
    rawMismatches: [],
    matchedPgRows: 0,
  };

  await forEachKeysetBatch({
    batchSize: VERIFY_MESSAGE_BATCH,
    fetchPage: (cursor: string | undefined, limit) =>
      cursor === undefined ? firstPage.all(limit) : nextPage.all(cursor, limit),
    getCursor: (row) => row.id,
    onBatch: async (batch) => {
      await compareMessageBatch(batch, prisma, state);
    },
  });

  const totalPgCount = await prisma.message.count();
  const extraPgRows =
    totalPgCount === state.matchedPgRows
      ? 0
      : await recordExtraPostgresMessages({
          prisma,
          seenIds: state.seenSqliteIds,
          pgRowHash: state.pgRowHash,
          pgRawHash: state.pgRawHash,
          tableMismatches: state.tableMismatches,
          rawMismatches: state.rawMismatches,
        });

  const sqliteRows = state.sqliteRowHash.count();
  const postgresRows = state.matchedPgRows + extraPgRows;
  const sqliteSha256 = state.sqliteRowHash.digestHex();
  const postgresSha256 = state.pgRowHash.digestHex();
  const sqliteRawDigest = state.sqliteRawHash.digestHex();
  const postgresRawDigest = state.pgRawHash.digestHex();

  return {
    table: {
      table: "messages",
      sqliteRows,
      postgresRows,
      sqliteSha256,
      postgresSha256,
      rowsEqual:
        sqliteRows === postgresRows &&
        sqliteSha256 === postgresSha256 &&
        state.tableMismatches.length === 0,
      mismatches: state.tableMismatches,
    },
    rawMime: {
      messageCount: sqliteRows,
      totalBytes: state.sqliteRawHash.totalBytes(),
      sqliteSha256: sqliteRawDigest,
      postgresSha256: postgresRawDigest,
      allBytesEqual:
        sqliteRows === postgresRows &&
        sqliteRawDigest === postgresRawDigest &&
        state.rawMismatches.length === 0,
      mismatches: state.rawMismatches,
    },
  };
}

/**
 * Verifies every table row-for-row, every `raw_mime` payload byte-for-byte via
 * SHA-256, and every Mail repository read path between SQLite and PostgreSQL.
 */
export async function verifyMailSqliteImport(input: {
  readonly snapshot: MailSqliteSnapshot;
  readonly sqlite: MailRepository;
  readonly postgres: MailRepository;
  readonly prisma: PrismaClient;
}): Promise<MailVerificationReport> {
  const { table: messagesTable, rawMime } = await compareMessagesTable(
    input.snapshot,
    input.prisma,
  );
  const attemptsTable = await compareDeliveryAttemptsTable(
    input.snapshot,
    input.prisma,
  );
  const readPaths = await compareReadPaths(
    input.snapshot,
    input.sqlite,
    input.postgres,
  );
  const tables = [messagesTable, attemptsTable];

  return {
    ok:
      tables.every((table) => table.rowsEqual) &&
      rawMime.allBytesEqual &&
      readPaths.mismatches.length === 0,
    tables,
    rawMime,
    readPaths,
  };
}
