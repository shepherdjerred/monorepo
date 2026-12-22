import { createHash, type Hash } from "node:crypto";
import type { PrismaClient } from "#generated/prisma/client.ts";
import type { MessageRow } from "@shepherdjerred/mail/server/schema.ts";
import type { MailRepository } from "@shepherdjerred/mail/server/store-types.ts";
import type { PrismaMessageFields } from "@shepherdjerred/mail/server/postgres/sql.ts";
import type { MailSqliteSnapshot } from "./sqlite-to-postgres.ts";
import {
  compareDeliveryAttemptsTable,
  feedJsonHash,
  type TableParitySummary,
} from "./verify-attempts-parity.ts";
import {
  compareReadPaths,
  type ReadPathParitySummary,
} from "./verify-read-paths.ts";

const VERIFY_MESSAGE_BATCH = 50;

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

function feedRawMimeHash(hash: Hash, id: string, rawBytes: Uint8Array): void {
  hash.update(id);
  hash.update(":");
  hash.update(rawBytes);
  hash.update("\n");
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
  readonly pgRowHash: Hash;
  readonly pgRawHash: Hash;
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
  const allPgIds = await prisma.message.findMany({
    select: { id: true },
    orderBy: { id: "asc" },
  });
  const extraIds = allPgIds
    .map((row) => row.id)
    .filter((id) => !seenIds.has(id));
  for (let i = 0; i < extraIds.length; i += VERIFY_MESSAGE_BATCH) {
    const slice = extraIds.slice(i, i + VERIFY_MESSAGE_BATCH);
    const rows = await prisma.message.findMany({
      where: { id: { in: slice } },
      orderBy: { id: "asc" },
    });
    for (const { rawMime, ...rest } of rows) {
      const right = canonicalMessageFromParts(rest, new Uint8Array(rawMime));
      feedJsonHash(pgRowHash, right.record);
      feedRawMimeHash(pgRawHash, right.record.id, right.rawBytes);
      tableMismatches.push(`messages:extra-in-postgres:${right.record.id}`);
      rawMismatches.push(`raw_mime:extra-in-postgres:${right.record.id}`);
    }
  }
  return extraIds.length;
}

type MessageCompareState = {
  readonly sqliteRowHash: Hash;
  readonly pgRowHash: Hash;
  readonly sqliteRawHash: Hash;
  readonly pgRawHash: Hash;
  readonly seenSqliteIds: Set<string>;
  readonly tableMismatches: string[];
  readonly rawMismatches: string[];
  sqliteRows: number;
  matchedPgRows: number;
  totalBytes: number;
};

async function compareMessageBatch(
  batch: readonly MessageRow[],
  prisma: PrismaClient,
  state: MessageCompareState,
): Promise<void> {
  const batchIds = batch.map((row) => row.id);
  const pgBatch = await prisma.message.findMany({
    where: { id: { in: batchIds } },
  });
  const pgById = new Map(pgBatch.map((row) => [row.id, row]));

  for (const sqliteRow of batch) {
    const left = canonicalizeSqliteMessage(sqliteRow);
    state.seenSqliteIds.add(left.record.id);
    state.sqliteRows += 1;
    state.totalBytes += left.rawBytes.byteLength;
    feedJsonHash(state.sqliteRowHash, left.record);
    feedRawMimeHash(state.sqliteRawHash, left.record.id, left.rawBytes);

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
    feedJsonHash(state.pgRowHash, right.record);
    feedRawMimeHash(state.pgRawHash, right.record.id, right.rawBytes);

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
    sqliteRowHash: createHash("sha256"),
    pgRowHash: createHash("sha256"),
    sqliteRawHash: createHash("sha256"),
    pgRawHash: createHash("sha256"),
    seenSqliteIds: new Set<string>(),
    tableMismatches: [],
    rawMismatches: [],
    sqliteRows: 0,
    matchedPgRows: 0,
    totalBytes: 0,
  };

  let afterId: string | null = null;
  for (;;) {
    const batch: MessageRow[] =
      afterId === null
        ? firstPage.all(VERIFY_MESSAGE_BATCH)
        : nextPage.all(afterId, VERIFY_MESSAGE_BATCH);
    const last = batch.at(-1);
    if (last === undefined) break;
    await compareMessageBatch(batch, prisma, state);
    afterId = last.id;
  }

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

  const postgresRows = state.matchedPgRows + extraPgRows;
  const sqliteSha256 = state.sqliteRowHash.digest("hex");
  const postgresSha256 = state.pgRowHash.digest("hex");
  const sqliteRawDigest = state.sqliteRawHash.digest("hex");
  const postgresRawDigest = state.pgRawHash.digest("hex");

  return {
    table: {
      table: "messages",
      sqliteRows: state.sqliteRows,
      postgresRows,
      sqliteSha256,
      postgresSha256,
      rowsEqual:
        state.sqliteRows === postgresRows &&
        sqliteSha256 === postgresSha256 &&
        state.tableMismatches.length === 0,
      mismatches: state.tableMismatches,
    },
    rawMime: {
      messageCount: state.sqliteRows,
      totalBytes: state.totalBytes,
      sqliteSha256: sqliteRawDigest,
      postgresSha256: postgresRawDigest,
      allBytesEqual:
        state.sqliteRows === postgresRows &&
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
