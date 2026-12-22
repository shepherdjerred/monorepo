import { Database } from "bun:sqlite";
import { chmod, mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createMailPrismaClient } from "@shepherdjerred/mail/server/postgres/sql.ts";
import { PostgresMailStore } from "@shepherdjerred/mail/server/postgres/store.ts";
import { createMigratedMailTestDatabase } from "@shepherdjerred/mail/server/postgres/test-database.ts";
import { MailStore } from "@shepherdjerred/mail/server/store.ts";
import { buildSampleEnqueueInput } from "@shepherdjerred/mail/server/store-contract.ts";
import { importMailSqliteIntoPostgres } from "./import-sqlite.ts";
import {
  cleanupStaleMailSnapshotDirs,
  openMailSqliteSnapshot,
} from "./sqlite-to-postgres.ts";
import { verifyMailSqliteImport } from "./verify-sqlite-import.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await chmod(dir, 0o755).catch(() => {
        /* directory may already be removed */
      });
      await rm(dir, { recursive: true, force: true });
    }
  }
});

async function seedSampleSqliteDatabase(): Promise<{
  readonly dir: string;
  readonly sqlitePath: string;
  readonly binaryMessageId: string;
  readonly expectedBinaryBytes: Uint8Array;
  readonly deletedAttemptHighWater: number;
}> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mail-import-test-"));
  tempDirs.push(dir);
  const sqlitePath = path.join(dir, "mail.sqlite");

  const store = MailStore.open(sqlitePath, {
    nowIso: "2026-12-16T10:00:00.000Z",
  });

  // 1. Sent HTTP message with 2 attempts (transient retry -> sent) and idempotency key.
  const sentMsg = store.enqueueMessage(
    buildSampleEnqueueInput({
      clientId: "alert-dashboard",
      protocol: "http",
      idempotencyKey: "alert-open-1",
      rfcMessageId: "<alert-1@sjer.red>",
      subject: "[FIRING] High memory on torvalds",
      tag: "alert-firing",
      plainBody: "Memory usage crossed 90%",
      htmlBody: "<h1>Memory</h1><p>90%</p>",
      headers: { "x-alert": "firing", subject: "[FIRING] High memory" },
      nowIso: "2026-12-16T09:00:00.000Z",
    }),
  );
  store.claimNextDue("2026-12-16T09:00:01.000Z");
  store.recordAttempt({
    messageId: sentMsg.message.id,
    startedAt: "2026-12-16T09:00:01.000Z",
    finishedAt: "2026-12-16T09:00:02.000Z",
    durationMs: 140,
    outcome: "transient_error",
    nextAttemptAt: "2026-12-16T09:00:30.000Z",
    smtpCode: 451,
    smtpResponse: "451 Temporary limit",
    error: "Temporary limit",
  });
  store.claimNextDue("2026-12-16T09:00:31.000Z");
  store.recordAttempt({
    messageId: sentMsg.message.id,
    startedAt: "2026-12-16T09:00:31.000Z",
    finishedAt: "2026-12-16T09:00:32.000Z",
    durationMs: 85,
    outcome: "sent",
    smtpCode: 250,
    smtpResponse: "250 2.0.0 Ok",
  });

  // 2. SMTP message with arbitrary binary bytes in raw_mime (NUL, high octets, CRLF).
  const expectedBinaryBytes = new Uint8Array([
    0x46, 0x72, 0x6f, 0x6d, 0x3a, 0x20, 0x73, 0x6d, 0x74, 0x70, 0x40, 0x73,
    0x6a, 0x65, 0x72, 0x2e, 0x72, 0x65, 0x64, 0x0d, 0x0a, 0x0d, 0x0a, 0x00,
    0x01, 0x02, 0x7f, 0x80, 0xc3, 0x28, 0xfe, 0xff, 0x00, 0x5a,
  ]);
  const binaryMsg = store.enqueueMessage(
    buildSampleEnqueueInput({
      clientId: "storm-forum-prod",
      protocol: "smtp",
      idempotencyKey: null,
      rfcMessageId: "<binary-2@sjer.red>",
      subject: "Binary attachment probe",
      tag: null,
      rawMime: expectedBinaryBytes,
      nowIso: "2026-12-16T09:30:00.000Z",
    }),
  );

  // 3. Failed message with a deleted trailing attempt to test AUTOINCREMENT high-water mark.
  const failedMsg = store.enqueueMessage(
    buildSampleEnqueueInput({
      clientId: "media",
      protocol: "http",
      idempotencyKey: "media-req-9",
      rfcMessageId: "<media-9@sjer.red>",
      subject: "Media notification failed",
      tag: "media-request",
      nowIso: "2026-12-16T09:45:00.000Z",
    }),
  );
  store.recordAttempt({
    messageId: failedMsg.message.id,
    startedAt: "2026-12-16T09:45:01.000Z",
    finishedAt: "2026-12-16T09:45:02.000Z",
    durationMs: 210,
    outcome: "permanent_error",
    smtpCode: 550,
    smtpResponse: "550 User unknown",
    error: "User unknown",
  });
  // Insert and delete one more attempt directly so sqlite_sequence.seq > MAX(id).
  store.recordAttempt({
    messageId: failedMsg.message.id,
    startedAt: "2026-12-16T09:46:01.000Z",
    finishedAt: "2026-12-16T09:46:02.000Z",
    durationMs: 110,
    outcome: "permanent_error",
    smtpCode: 550,
    smtpResponse: "550 User unknown",
    error: "User unknown",
  });
  store.close();

  const rawDb = new Database(sqlitePath);
  const maxBeforeDelete =
    rawDb
      .query<{ readonly id: number }, []>(
        "SELECT MAX(id) AS id FROM delivery_attempts",
      )
      .get()?.id ?? 0;
  rawDb.run("DELETE FROM delivery_attempts WHERE id = ?", [maxBeforeDelete]);
  // Leave WAL uncheckpointed deliberately to verify read-only snapshot WAL replay.
  rawDb.close(false);

  return {
    dir,
    sqlitePath,
    binaryMessageId: binaryMsg.message.id,
    expectedBinaryBytes,
    deletedAttemptHighWater: maxBeforeDelete,
  };
}

describe("SQLite -> PostgreSQL cutover importer and parity verifier", () => {
  test("copies rows and raw MIME bytes from a read-only directory, verifies SHA-256 parity, enforces cutover idempotency, and advances sequences", async () => {
    const db = await createMigratedMailTestDatabase();
    const seeded = await seedSampleSqliteDatabase();
    try {
      // Simulate Kubernetes readOnly: true volume mount on /var/lib/mail.
      await chmod(seeded.dir, 0o555);

      const rehearsal = await importMailSqliteIntoPostgres({
        from: seeded.sqlitePath,
        databaseUrl: db.databaseUrl,
        cutover: false,
      });
      expect(rehearsal.status).toBe("verified");
      if (rehearsal.status === "verified") {
        expect(rehearsal.report.ok).toBe(true);
        expect(rehearsal.report.tables).toEqual([
          expect.objectContaining({
            table: "messages",
            sqliteRows: 3,
            postgresRows: 3,
            rowsEqual: true,
            mismatches: [],
          }),
          expect.objectContaining({
            table: "delivery_attempts",
            sqliteRows: 3,
            postgresRows: 3,
            rowsEqual: true,
            mismatches: [],
          }),
        ]);
        expect(rehearsal.report.rawMime.allBytesEqual).toBe(true);
        expect(rehearsal.report.rawMime.sqliteSha256).toBe(
          rehearsal.report.rawMime.postgresSha256,
        );
        expect(rehearsal.report.readPaths.mismatches).toEqual([]);
        expect(rehearsal.report.readPaths.checks).toBeGreaterThan(15);
      }

      const cutover = await importMailSqliteIntoPostgres({
        from: seeded.sqlitePath,
        databaseUrl: db.databaseUrl,
        cutover: true,
        now: () => new Date("2026-12-16T12:00:00.000Z"),
      });
      expect(cutover.status).toBe("cut-over");

      // Write a post-cutover message & attempt in PostgreSQL and verify sequence never reuses deleted IDs.
      const pgStore = await PostgresMailStore.connect(db.databaseUrl, {
        nowIso: "2026-12-16T12:01:00.000Z",
      });
      try {
        const claimed = await pgStore.claimNextDue("2026-12-16T12:01:00.000Z");
        expect(claimed?.id).toBe(seeded.binaryMessageId);
        expect(claimed?.rawMime).toEqual(seeded.expectedBinaryBytes);

        await pgStore.recordAttempt({
          messageId: seeded.binaryMessageId,
          startedAt: "2026-12-16T12:01:01.000Z",
          finishedAt: "2026-12-16T12:01:02.000Z",
          durationMs: 50,
          outcome: "sent",
          smtpCode: 250,
          smtpResponse: "250 Ok",
        });
        const detail = await pgStore.getMessageDetail(seeded.binaryMessageId);
        expect(detail?.attempts[0]?.id).toBeGreaterThan(
          seeded.deletedAttemptHighWater,
        );

        // Second --cutover exits immediately without touching PostgreSQL.
        const secondCutover = await importMailSqliteIntoPostgres({
          from: seeded.sqlitePath,
          databaseUrl: db.databaseUrl,
          cutover: true,
        });
        expect(secondCutover.status).toBe("already-cut-over");

        // Rehearsal after cutover is refused so primary PostgreSQL can never be overwritten.
        const postCutoverRehearsal = await importMailSqliteIntoPostgres({
          from: seeded.sqlitePath,
          databaseUrl: db.databaseUrl,
          cutover: false,
        });
        expect(postCutoverRehearsal.status).toBe("refused");

        // Confirm post-cutover state survived untouched.
        const postCutoverDetail = await pgStore.getMessageDetail(
          seeded.binaryMessageId,
        );
        expect(postCutoverDetail?.status).toBe("sent");
      } finally {
        await pgStore.close();
      }
    } finally {
      await db.drop();
    }
  });
});

describe("SQLite -> PostgreSQL parity discrepancy detection", () => {
  test("verifier catches single-byte raw_mime tampering and extra PostgreSQL rows", async () => {
    const db = await createMigratedMailTestDatabase();
    const seeded = await seedSampleSqliteDatabase();
    const prisma = createMailPrismaClient(db.databaseUrl);
    try {
      const imported = await importMailSqliteIntoPostgres({
        from: seeded.sqlitePath,
        databaseUrl: db.databaseUrl,
        cutover: false,
      });
      expect(imported.status).toBe("verified");

      // Flip 1 byte in PostgreSQL's raw_mime column.
      const tampered = new Uint8Array(seeded.expectedBinaryBytes);
      tampered[tampered.length - 1] = (tampered.at(-1) ?? 0) ^ 0xff;
      await prisma.message.update({
        where: { id: seeded.binaryMessageId },
        data: { rawMime: tampered },
      });

      const snapshot = await openMailSqliteSnapshot(seeded.sqlitePath);
      try {
        const postgres = await PostgresMailStore.fromClient(prisma, {
          runStartupHousekeeping: false,
        });
        const report = await verifyMailSqliteImport({
          snapshot,
          sqlite: snapshot.store,
          postgres,
          prisma,
        });
        expect(report.ok).toBe(false);
        expect(report.rawMime.allBytesEqual).toBe(false);
        expect(report.rawMime.mismatches).toContain(
          `raw_mime:sha256-mismatch:${seeded.binaryMessageId}`,
        );
        expect(report.tables[0]?.rowsEqual).toBe(false);

        // Also insert an extra PostgreSQL message + attempt to exercise keyset extra-row scanning.
        await prisma.message.create({
          data: {
            id: "zzz-extra-pg-message",
            clientId: "alert-dashboard",
            protocol: "http",
            rfcMessageId: "<extra-pg@sjer.red>",
            mailFrom: "mail@sjer.red",
            rcptToJson: '["ops@sjer.red"]',
            fromHeader: "mail@sjer.red",
            toHeader: "ops@sjer.red",
            subject: "Extra Postgres row",
            headersJson: "{}",
            rawMime: new Uint8Array([0x41, 0x42]),
            sizeBytes: 2,
            status: "queued",
            attemptCount: 0,
            nextAttemptAt: "2026-12-16T11:00:00.000Z",
            createdAt: "2026-12-16T11:00:00.000Z",
            updatedAt: "2026-12-16T11:00:00.000Z",
          },
        });
        const extraAttempt = await prisma.deliveryAttempt.create({
          data: {
            messageId: "zzz-extra-pg-message",
            attemptNumber: 1,
            startedAt: "2026-12-16T11:00:01.000Z",
            finishedAt: "2026-12-16T11:00:02.000Z",
            durationMs: 12,
            outcome: "sent",
          },
        });
        const extraReport = await verifyMailSqliteImport({
          snapshot,
          sqlite: snapshot.store,
          postgres,
          prisma,
        });
        expect(extraReport.ok).toBe(false);
        expect(extraReport.tables[0]?.mismatches).toContain(
          "messages:extra-in-postgres:zzz-extra-pg-message",
        );
        expect(extraReport.rawMime.mismatches).toContain(
          "raw_mime:extra-in-postgres:zzz-extra-pg-message",
        );
        expect(extraReport.tables[1]?.mismatches).toContain(
          `delivery_attempts:extra-in-postgres:${String(extraAttempt.id)}`,
        );
      } finally {
        await snapshot.release();
      }
    } finally {
      await prisma.$disconnect();
      await db.drop();
    }
  });

  test("streams multi-batch copies and SHA-256 parity across pagination boundaries and removes stale snapshot directories", async () => {
    const db = await createMigratedMailTestDatabase();
    const dir = await mkdtemp(path.join(os.tmpdir(), "mail-import-batch-"));
    tempDirs.push(dir);
    const sqlitePath = path.join(dir, "mail.sqlite");
    const staleDir = await mkdtemp(path.join(dir, "mail-sqlite-snapshot-"));
    const keepDir = await mkdtemp(path.join(dir, "keep-other-"));

    try {
      const removed = await cleanupStaleMailSnapshotDirs(dir);
      expect(removed).toBe(1);
      expect(await Bun.file(staleDir).exists()).toBe(false);
      expect(await stat(keepDir)).toBeDefined();

      const store = MailStore.open(sqlitePath, {
        nowIso: "2026-12-16T10:00:00.000Z",
      });
      for (let i = 0; i < 65; i += 1) {
        const enq = store.enqueueMessage(
          buildSampleEnqueueInput({
            clientId: "alert-dashboard",
            protocol: "http",
            idempotencyKey: `batch-key-${String(i)}`,
            rfcMessageId: `<batch-${String(i)}@sjer.red>`,
            subject: `Batch message ${String(i)}`,
            tag: "batch-test",
            rawMime: new Uint8Array([i & 0xff, (i * 7) & 0xff, 0x00, 0xfe]),
            nowIso: "2026-12-16T09:00:00.000Z",
          }),
        );
        store.recordAttempt({
          messageId: enq.message.id,
          startedAt: "2026-12-16T09:00:01.000Z",
          finishedAt: "2026-12-16T09:00:02.000Z",
          durationMs: 10 + i,
          outcome: "sent",
          smtpCode: 250,
          smtpResponse: "250 Ok",
        });
      }
      store.close();

      const cutover = await importMailSqliteIntoPostgres({
        from: sqlitePath,
        databaseUrl: db.databaseUrl,
        cutover: true,
      });
      expect(cutover.status).toBe("cut-over");
      if (cutover.status === "cut-over") {
        expect(cutover.report.ok).toBe(true);
        expect(cutover.report.tables[0]?.sqliteRows).toBe(65);
        expect(cutover.report.tables[0]?.postgresRows).toBe(65);
        expect(cutover.report.tables[1]?.sqliteRows).toBe(65);
        expect(cutover.report.tables[1]?.postgresRows).toBe(65);
        expect(cutover.report.rawMime.allBytesEqual).toBe(true);
      }
    } finally {
      await db.drop();
    }
  });
});
