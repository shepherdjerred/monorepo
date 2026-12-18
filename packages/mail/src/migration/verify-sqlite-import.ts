import { createHash } from "node:crypto";
import type { PrismaClient } from "#generated/prisma/client.ts";
import { MESSAGE_STATUSES } from "@shepherdjerred/mail/shared/contract.ts";
import type {
  DeliveryAttemptRow,
  MessageRow,
} from "@shepherdjerred/mail/server/schema.ts";
import type { MailRepository } from "@shepherdjerred/mail/server/store-types.ts";
import type { PrismaMessageFields } from "@shepherdjerred/mail/server/postgres/sql.ts";
import type { RelayOverviewMetadata } from "@shepherdjerred/mail/server/store-queries.ts";
import type { MailSqliteSnapshot, MailTable } from "./sqlite-to-postgres.ts";

export type TableParitySummary = {
  readonly table: MailTable;
  readonly sqliteRows: number;
  readonly postgresRows: number;
  readonly sqliteSha256: string;
  readonly postgresSha256: string;
  readonly rowsEqual: boolean;
  readonly mismatches: readonly string[];
};

export type RawMimeParitySummary = {
  readonly messageCount: number;
  readonly totalBytes: number;
  readonly sqliteSha256: string;
  readonly postgresSha256: string;
  readonly allBytesEqual: boolean;
  readonly mismatches: readonly string[];
};

export type ReadPathParitySummary = {
  readonly checks: number;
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

function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sha256Json(records: readonly unknown[]): string {
  const hash = createHash("sha256");
  for (const record of records) {
    hash.update(JSON.stringify(record));
    hash.update("\n");
  }
  return hash.digest("hex");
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

function accumulateMessages(
  items: readonly {
    readonly record: CanonicalMessageRecord;
    readonly rawBytes: Uint8Array;
  }[],
): {
  readonly canonical: CanonicalMessageRecord[];
  readonly rawById: Map<string, string>;
  readonly rawDigest: string;
  readonly totalBytes: number;
} {
  const canonical: CanonicalMessageRecord[] = [];
  const rawById = new Map<string, string>();
  const rawHash = createHash("sha256");
  let totalBytes = 0;
  for (const { record, rawBytes } of items) {
    canonical.push(record);
    rawById.set(record.id, record.rawMimeSha256);
    rawHash.update(record.id);
    rawHash.update(":");
    rawHash.update(rawBytes);
    rawHash.update("\n");
    totalBytes += rawBytes.byteLength;
  }
  return { canonical, rawById, rawDigest: rawHash.digest("hex"), totalBytes };
}

async function compareMessagesTable(
  snapshot: MailSqliteSnapshot,
  prisma: PrismaClient,
): Promise<{
  readonly table: TableParitySummary;
  readonly rawMime: RawMimeParitySummary;
}> {
  const sqliteRows = snapshot.db
    .query<MessageRow, []>("SELECT * FROM messages ORDER BY id ASC")
    .all();
  const pgRows = await prisma.message.findMany({ orderBy: { id: "asc" } });

  const left = accumulateMessages(
    sqliteRows.map((row) => canonicalizeSqliteMessage(row)),
  );
  const right = accumulateMessages(
    pgRows.map(({ rawMime, ...rest }) =>
      canonicalMessageFromParts(rest, new Uint8Array(rawMime)),
    ),
  );

  const tableMismatches: string[] = [];
  const rawMismatches: string[] = [];
  const pgById = new Map(right.canonical.map((row) => [row.id, row]));
  const sqliteById = new Map(left.canonical.map((row) => [row.id, row]));

  for (const [id, leftRow] of sqliteById) {
    const rightRow = pgById.get(id);
    if (rightRow === undefined) {
      tableMismatches.push(`messages:missing-in-postgres:${id}`);
      rawMismatches.push(`raw_mime:missing-in-postgres:${id}`);
      continue;
    }
    if (!Bun.deepEquals(leftRow, rightRow, true)) {
      tableMismatches.push(`messages:row-mismatch:${id}`);
    }
    if (left.rawById.get(id) !== right.rawById.get(id)) {
      rawMismatches.push(`raw_mime:sha256-mismatch:${id}`);
    }
  }
  for (const id of pgById.keys()) {
    if (!sqliteById.has(id)) {
      tableMismatches.push(`messages:extra-in-postgres:${id}`);
      rawMismatches.push(`raw_mime:extra-in-postgres:${id}`);
    }
  }

  const sqliteSha256 = sha256Json(left.canonical);
  const postgresSha256 = sha256Json(right.canonical);

  return {
    table: {
      table: "messages",
      sqliteRows: left.canonical.length,
      postgresRows: right.canonical.length,
      sqliteSha256,
      postgresSha256,
      rowsEqual:
        left.canonical.length === right.canonical.length &&
        sqliteSha256 === postgresSha256 &&
        tableMismatches.length === 0,
      mismatches: tableMismatches,
    },
    rawMime: {
      messageCount: left.canonical.length,
      totalBytes: left.totalBytes,
      sqliteSha256: left.rawDigest,
      postgresSha256: right.rawDigest,
      allBytesEqual:
        left.canonical.length === right.canonical.length &&
        left.rawDigest === right.rawDigest &&
        rawMismatches.length === 0,
      mismatches: rawMismatches,
    },
  };
}

async function compareDeliveryAttemptsTable(
  snapshot: MailSqliteSnapshot,
  prisma: PrismaClient,
): Promise<TableParitySummary> {
  const sqliteRows = snapshot.db
    .query<DeliveryAttemptRow, []>(
      "SELECT * FROM delivery_attempts ORDER BY id ASC",
    )
    .all();
  const pgRows = await prisma.deliveryAttempt.findMany({
    orderBy: { id: "asc" },
  });

  const sqliteCanonical: CanonicalAttemptRecord[] = sqliteRows.map((row) => ({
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
  }));

  const pgCanonical: CanonicalAttemptRecord[] = pgRows.map((row) => ({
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
  }));

  const mismatches: string[] = [];
  const sqliteById = new Map(sqliteCanonical.map((row) => [row.id, row]));
  const pgById = new Map(pgCanonical.map((row) => [row.id, row]));

  for (const [id, left] of sqliteById) {
    const right = pgById.get(id);
    if (right === undefined) {
      mismatches.push(`delivery_attempts:missing-in-postgres:${String(id)}`);
    } else if (!Bun.deepEquals(left, right, true)) {
      mismatches.push(`delivery_attempts:row-mismatch:${String(id)}`);
    }
  }
  for (const id of pgById.keys()) {
    if (!sqliteById.has(id)) {
      mismatches.push(`delivery_attempts:extra-in-postgres:${String(id)}`);
    }
  }

  const sqliteSha256 = sha256Json(sqliteCanonical);
  const postgresSha256 = sha256Json(pgCanonical);

  return {
    table: "delivery_attempts",
    sqliteRows: sqliteCanonical.length,
    postgresRows: pgCanonical.length,
    sqliteSha256,
    postgresSha256,
    rowsEqual:
      sqliteCanonical.length === pgCanonical.length &&
      sqliteSha256 === postgresSha256 &&
      mismatches.length === 0,
    mismatches,
  };
}

const PROBE_RELAY_META: RelayOverviewMetadata = {
  enabled: true,
  upstreamHost: "smtp.fastmail.com",
  upstreamPort: 587,
  smtpListenerPort: 25,
  smtpTlsCertExpiresAt: null,
  retentionDays: 30,
};

async function compareReadPaths(
  snapshot: MailSqliteSnapshot,
  sqlite: MailRepository,
  postgres: MailRepository,
): Promise<ReadPathParitySummary> {
  const mismatches: string[] = [];
  let checks = 0;

  async function assertEqual(
    name: string,
    read: (store: MailRepository) => Promise<unknown>,
  ): Promise<void> {
    checks += 1;
    const [left, right] = await Promise.all([read(sqlite), read(postgres)]);
    if (!Bun.deepEquals(left, right, true)) {
      mismatches.push(name);
    }
  }

  await assertEqual("statusCounts", async (s) => await s.statusCounts());
  await assertEqual(
    "nextDueTimestamp",
    async (s) => await s.nextDueTimestamp(),
  );

  const clientIds = snapshot.db
    .query<{ readonly client_id: string }, []>(
      "SELECT DISTINCT client_id FROM messages ORDER BY client_id ASC",
    )
    .all()
    .map((r) => r.client_id);

  const latestIso =
    snapshot.db
      .query<{ readonly latest: string | null }, []>(
        "SELECT MAX(updated_at) AS latest FROM messages",
      )
      .get()?.latest ?? "2026-12-16T00:00:00.000Z";

  await assertEqual(
    "overview",
    async (s) => await s.getOverview(PROBE_RELAY_META, clientIds, latestIso),
  );

  for (const status of ["all", "active", ...MESSAGE_STATUSES] as const) {
    await assertEqual(
      `listMessages:status=${status}`,
      async (s) => await s.listMessages({ status, limit: 200 }),
    );
  }

  for (const clientId of clientIds) {
    await assertEqual(
      `listMessages:client=${clientId}`,
      async (s) => await s.listMessages({ clientId, limit: 200 }),
    );
    await assertEqual(
      `countClientMessagesSince:${clientId}`,
      async (s) =>
        await s.countClientMessagesSince(clientId, "1970-01-01T00:00:00.000Z"),
    );
  }

  const messages = snapshot.db
    .query<
      {
        readonly id: string;
        readonly client_id: string;
        readonly idempotency_key: string | null;
        readonly tag: string | null;
        readonly subject: string;
      },
      []
    >(
      "SELECT id, client_id, idempotency_key, tag, subject FROM messages ORDER BY id ASC",
    )
    .all();

  const seenTags = new Set<string>();
  const seenQueries = new Set<string>();

  for (const msg of messages) {
    await assertEqual(
      `detail:${msg.id}`,
      async (s) => await s.getMessageDetail(msg.id),
    );
    await assertEqual(
      `receipt:${msg.client_id}:${msg.id}`,
      async (s) => await s.getReceipt(msg.client_id, msg.id),
    );
    if (msg.idempotency_key !== null) {
      const key = msg.idempotency_key;
      await assertEqual(
        `idempotency:${msg.client_id}:${key}`,
        async (s) => await s.findByIdempotencyKey(msg.client_id, key),
      );
    }
    if (msg.tag !== null && !seenTags.has(msg.tag)) {
      seenTags.add(msg.tag);
      const tag = msg.tag;
      await assertEqual(
        `listMessages:tag=${tag}`,
        async (s) => await s.listMessages({ tag, limit: 200 }),
      );
    }
    const token = msg.subject.trim().split(/\s+/u)[0];
    if (token !== undefined && token.length >= 3 && seenQueries.size < 25) {
      const lowered = token.toLowerCase();
      if (!seenQueries.has(lowered)) {
        seenQueries.add(lowered);
        await assertEqual(
          `listMessages:q=${lowered}`,
          async (s) => await s.listMessages({ q: lowered, limit: 200 }),
        );
      }
    }
  }

  return { checks, mismatches };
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
