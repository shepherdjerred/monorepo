/**
 * Moves Mail's outbox and delivery-attempt ledger from its SQLite file into
 * PostgreSQL. The source file (plus any `-wal` / `-shm` sidecars) is copied
 * into a private temporary directory before opening so a read-only PVC mount
 * never fails on WAL replay and is never mutated. All rows copy inside one
 * PostgreSQL transaction, replacing whatever PostgreSQL held until the cutover
 * marker is written.
 */
import { Database } from "bun:sqlite";
import { copyFile, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PrismaClient } from "#generated/prisma/client.ts";
import { AttemptOutcomeSchema } from "@shepherdjerred/mail/shared/contract.ts";
import {
  parseMessageProtocol,
  parseMessageStatus,
  type DeliveryAttemptRow,
  type MessageRow,
} from "@shepherdjerred/mail/server/schema.ts";
import { MailStore } from "@shepherdjerred/mail/server/store.ts";
import { toPrismaBytes } from "@shepherdjerred/mail/server/postgres/sql.ts";
import {
  applyBoundedSqlitePragmas,
  forEachKeysetBatch,
} from "./streaming-parity.ts";

/** Written once the cutover import passes every verification gate. */
export const STORAGE_CUTOVER_KEY = "storage_cutover";

const SNAPSHOT_DIR_PREFIX = "mail-sqlite-snapshot-";
const MESSAGE_BATCH = 25;
const ATTEMPT_BATCH = 500;
const COPY_TRANSACTION = { maxWait: 60_000, timeout: 30 * 60_000 } as const;

/**
 * Removes orphaned `mail-sqlite-snapshot-*` staging directories left in
 * `os.tmpdir()` by crashed or OOMKilled retries so ephemeral storage stays
 * bounded across init-container restarts.
 */
export async function cleanupStaleMailSnapshotDirs(
  baseDir = os.tmpdir(),
): Promise<number> {
  const entries = await readdir(baseDir, { withFileTypes: true }).catch(
    () => [],
  );
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(SNAPSHOT_DIR_PREFIX)) {
      continue;
    }
    await rm(path.join(baseDir, entry.name), { recursive: true, force: true });
    removed += 1;
  }
  return removed;
}

export type MailTable = "messages" | "delivery_attempts";

export const MAIL_TABLES: readonly MailTable[] = [
  "messages",
  "delivery_attempts",
];

export type MailTableCounts = Readonly<Record<MailTable, number>>;

/** A consistent SQLite read snapshot backed by an isolated temporary copy. */
export type MailSqliteSnapshot = {
  readonly db: Database;
  readonly store: MailStore;
  readonly release: () => Promise<void>;
};

async function copyIfExists(src: string, dest: string): Promise<void> {
  try {
    await stat(src);
  } catch {
    return;
  }
  await copyFile(src, dest);
}

/**
 * Copies `sqlitePath` and any WAL/SHM sidecars into a temporary directory,
 * opens the copy so any uncheckpointed WAL frames replay cleanly without
 * touching the read-only source volume, and pins a single read snapshot.
 */
export async function openMailSqliteSnapshot(
  sqlitePath: string,
): Promise<MailSqliteSnapshot> {
  await stat(sqlitePath);
  const stagingDir = await mkdtemp(path.join(os.tmpdir(), SNAPSHOT_DIR_PREFIX));
  const stagedPath = path.join(stagingDir, "mail.sqlite");
  try {
    await copyFile(sqlitePath, stagedPath);
    await copyIfExists(`${sqlitePath}-wal`, `${stagedPath}-wal`);
    await copyIfExists(`${sqlitePath}-shm`, `${stagedPath}-shm`);

    const db = new Database(stagedPath);
    applyBoundedSqlitePragmas(db, { foreignKeys: true });
    db.run("BEGIN");
    // First read pins the snapshot transaction for every subsequent query.
    db.query("SELECT COUNT(*) AS n FROM messages").get();
    const store = MailStore.fromSnapshotDatabase(db);
    return {
      db,
      store,
      release: async () => {
        try {
          store.close();
          db.run("ROLLBACK");
          db.close(false);
        } finally {
          await rm(stagingDir, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true });
    throw error;
  }
}

export function countMailSqliteRows(db: Database): MailTableCounts {
  const count = (table: MailTable): number =>
    db
      .query<{ readonly n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`)
      .get()?.n ?? 0;
  return {
    messages: count("messages"),
    delivery_attempts: count("delivery_attempts"),
  };
}

function sqliteSequenceHighWater(db: Database, table: string): number {
  const exists = db
    .query<{ readonly n: number }, []>(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'sqlite_sequence'",
    )
    .get();
  if ((exists?.n ?? 0) === 0) {
    return 0;
  }
  return (
    db
      .query<{ readonly seq: number }, [string]>(
        "SELECT seq FROM sqlite_sequence WHERE name = ?",
      )
      .get(table)?.seq ?? 0
  );
}

type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

async function copyMessages(db: Database, tx: Tx): Promise<number> {
  const firstPage = db.query<MessageRow, [number]>(
    "SELECT * FROM messages ORDER BY id ASC LIMIT ?",
  );
  const nextPage = db.query<MessageRow, [string, number]>(
    "SELECT * FROM messages WHERE id > ? ORDER BY id ASC LIMIT ?",
  );
  return await forEachKeysetBatch({
    batchSize: MESSAGE_BATCH,
    fetchPage: (cursor: string | undefined, limit) =>
      cursor === undefined ? firstPage.all(limit) : nextPage.all(cursor, limit),
    getCursor: (row) => row.id,
    onBatch: async (rows) => {
      await tx.message.createMany({
        data: rows.map((row) => ({
          id: row.id,
          clientId: row.client_id,
          protocol: parseMessageProtocol(row.protocol),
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
          rawMime: toPrismaBytes(new Uint8Array(row.raw_mime)),
          sizeBytes: row.size_bytes,
          status: parseMessageStatus(row.status),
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
        })),
      });
    },
  });
}

async function copyDeliveryAttempts(db: Database, tx: Tx): Promise<number> {
  const page = db.query<DeliveryAttemptRow, [number, number]>(
    "SELECT * FROM delivery_attempts WHERE id > ? ORDER BY id ASC LIMIT ?",
  );
  return await forEachKeysetBatch({
    batchSize: ATTEMPT_BATCH,
    fetchPage: (cursor: number | undefined, limit) =>
      page.all(cursor ?? 0, limit),
    getCursor: (row) => row.id,
    onBatch: async (rows) => {
      await tx.deliveryAttempt.createMany({
        data: rows.map((row) => ({
          id: row.id,
          messageId: row.message_id,
          attemptNumber: row.attempt_number,
          startedAt: row.started_at,
          finishedAt: row.finished_at,
          durationMs: row.duration_ms,
          outcome: AttemptOutcomeSchema.parse(row.outcome),
          smtpCode: row.smtp_code,
          smtpResponse: row.smtp_response,
          error: row.error,
        })),
      });
    },
  });
}

async function advanceDeliveryAttemptsSequence(
  db: Database,
  tx: Tx,
): Promise<void> {
  const highWater = sqliteSequenceHighWater(db, "delivery_attempts");
  await tx.$executeRawUnsafe(
    `SELECT setval(
      pg_get_serial_sequence('delivery_attempts', 'id'),
      GREATEST(COALESCE((SELECT MAX(id) FROM delivery_attempts), 0), $1::int, 1),
      GREATEST(COALESCE((SELECT MAX(id) FROM delivery_attempts), 0), $1::int) > 0
    )`,
    highWater,
  );
}

/**
 * Replaces every Mail row in PostgreSQL with the SQLite snapshot's rows,
 * preserving IDs, exact raw MIME `BYTEA` payloads, and sequence high-water
 * marks.
 */
export async function copyMailSqliteToPostgres(
  snapshot: MailSqliteSnapshot,
  prisma: PrismaClient,
): Promise<MailTableCounts> {
  const { db } = snapshot;
  return await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      "TRUNCATE delivery_attempts, messages, meta RESTART IDENTITY CASCADE",
    );
    const messages = await copyMessages(db, tx);
    const deliveryAttempts = await copyDeliveryAttempts(db, tx);
    await advanceDeliveryAttemptsSequence(db, tx);

    const expected = countMailSqliteRows(db);
    if (
      expected.messages !== messages ||
      expected.delivery_attempts !== deliveryAttempts
    ) {
      throw new Error(
        `Copied counts (${String(messages)} messages, ${String(deliveryAttempts)} attempts) do not match snapshot (${String(expected.messages)}, ${String(expected.delivery_attempts)})`,
      );
    }
    return expected;
  }, COPY_TRANSACTION);
}

export async function readMailCutoverMarker(
  prisma: PrismaClient,
): Promise<string | undefined> {
  const row = await prisma.meta.findUnique({
    where: { key: STORAGE_CUTOVER_KEY },
  });
  return row?.value;
}

export async function writeMailCutoverMarker(
  prisma: PrismaClient,
  value: string,
): Promise<void> {
  await prisma.meta.create({
    data: { key: STORAGE_CUTOVER_KEY, value },
  });
}
