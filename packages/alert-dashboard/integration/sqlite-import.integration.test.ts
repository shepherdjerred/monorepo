import { Database } from "bun:sqlite";
import { chmod, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Temporal } from "@js-temporal/polyfill";
import { LlmTraceArchiveStore } from "@shepherdjerred/llm-observability/archive-index";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { toReportRunScalarFields } from "#application/reports/report-mappers";
import { runHubSqliteCutover } from "#infrastructure/migration/sqlite-import";
import {
  cleanupStaleStagingDirs,
  stageAndOpenSqlite,
} from "#infrastructure/migration/sqlite-staging";
import { verifySqliteImportParity } from "#infrastructure/migration/verify-sqlite-import";
import { FIXTURE_OPS_FACETS } from "#test-fixtures/ops-facets";
import { fixtureOpsIngest } from "#test-fixtures/ops-snapshot";
import { fixtureReportIngestBatch } from "#test-fixtures/reports-fixture";
import {
  nanoseconds,
  pgFixture,
  resetDatabase,
  setupPostgresFixture,
  teardownPostgresFixture,
} from "./postgres-fixture.ts";

const LEGACY_SQLITE_SCHEMA = `
CREATE TABLE "AlertOccurrence" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "source" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "startedAtNs" BIGINT NOT NULL,
    "openedAtNs" BIGINT NOT NULL,
    "resolvedAtNs" BIGINT,
    "lastSeenAtNs" BIGINT NOT NULL,
    "missingSinceNs" BIGINT,
    "absentSnapshots" INTEGER NOT NULL DEFAULT 0,
    "firstNotifiedAtNs" BIGINT,
    "haNotifiedAtNs" BIGINT,
    "lifecycleState" TEXT NOT NULL,
    "suppressionState" TEXT NOT NULL,
    "resolutionSource" TEXT,
    "alertname" TEXT NOT NULL,
    "namespace" TEXT,
    "severity" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "generatorUrl" TEXT,
    "labels" JSONB NOT NULL,
    "annotations" JSONB NOT NULL
);
CREATE TABLE "AlertEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "occurrenceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "occurredAtNs" BIGINT NOT NULL,
    "source" TEXT NOT NULL,
    "detail" JSONB,
    CONSTRAINT "AlertEvent_occurrenceId_fkey" FOREIGN KEY ("occurrenceId") REFERENCES "AlertOccurrence" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "WebhookDelivery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "receivedAtNs" BIGINT NOT NULL,
    "groupKey" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "receiver" TEXT NOT NULL,
    "truncatedAlerts" INTEGER NOT NULL DEFAULT 0,
    "notificationReason" TEXT,
    "payloadHash" TEXT NOT NULL,
    "occurrenceIds" JSONB NOT NULL,
    "rawPayload" JSONB,
    "rawExpiresAtNs" BIGINT NOT NULL
);
CREATE TABLE "AlertOccurrenceLabel" (
    "occurrenceId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    PRIMARY KEY ("occurrenceId", "key"),
    CONSTRAINT "AlertOccurrenceLabel_occurrenceId_fkey" FOREIGN KEY ("occurrenceId") REFERENCES "AlertOccurrence" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "WebhookDeliveryOccurrence" (
    "deliveryId" TEXT NOT NULL,
    "occurrenceId" TEXT NOT NULL,
    PRIMARY KEY ("deliveryId", "occurrenceId"),
    CONSTRAINT "WebhookDeliveryOccurrence_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "WebhookDelivery" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WebhookDeliveryOccurrence_occurrenceId_fkey" FOREIGN KEY ("occurrenceId") REFERENCES "AlertOccurrence" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "SnapshotRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "startedAtNs" BIGINT NOT NULL,
    "completedAtNs" BIGINT NOT NULL,
    "status" TEXT NOT NULL,
    "activeCount" INTEGER NOT NULL,
    "openedCount" INTEGER NOT NULL,
    "resolvedCount" INTEGER NOT NULL,
    "error" TEXT
);
CREATE TABLE "EmailOutbox" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAtNs" BIGINT NOT NULL,
    "nextAttemptAtNs" BIGINT NOT NULL,
    "sentAtNs" BIGINT,
    "sendingAtNs" BIGINT,
    "sendClaimId" TEXT,
    "canceledAtNs" BIGINT,
    "canceledBy" TEXT,
    "cancellationReason" TEXT,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "messageId" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "occurrenceIds" JSONB NOT NULL,
    "subject" TEXT NOT NULL,
    "htmlBody" TEXT NOT NULL,
    "plainBody" TEXT,
    "lastError" TEXT
);
CREATE TABLE "HomeAssistantOutbox" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "occurrenceId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "notificationId" TEXT NOT NULL,
    "title" TEXT,
    "message" TEXT,
    "createdAtNs" BIGINT NOT NULL,
    "nextAttemptAtNs" BIGINT NOT NULL,
    "sentAtNs" BIGINT,
    "sendingAtNs" BIGINT,
    "sendClaimId" TEXT,
    "canceledAtNs" BIGINT,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    CONSTRAINT "HomeAssistantOutbox_occurrenceId_fkey" FOREIGN KEY ("occurrenceId") REFERENCES "AlertOccurrence" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "OpsSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "generatedAtNs" BIGINT NOT NULL,
    "receivedAtNs" BIGINT NOT NULL,
    "severity" TEXT NOT NULL,
    "payload" JSONB NOT NULL
);
CREATE TABLE "ChangeEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "source" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "service" TEXT,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "occurredAtNs" BIGINT NOT NULL,
    "severity" TEXT NOT NULL,
    "url" TEXT,
    "receivedAtNs" BIGINT NOT NULL
);
CREATE TABLE "ViewerCursor" (
    "consumer" TEXT NOT NULL PRIMARY KEY,
    "lastSeenAtNs" BIGINT NOT NULL,
    "seenSignalIds" JSONB NOT NULL
);
CREATE TABLE "DigestRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kind" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "skipReason" TEXT,
    "createdAtNs" BIGINT NOT NULL,
    "claimedAtNs" BIGINT,
    "sentAtNs" BIGINT,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "messageId" TEXT NOT NULL,
    "subject" TEXT,
    "lastError" TEXT,
    "severity" TEXT,
    "summary" TEXT,
    "needsMeCount" INTEGER,
    "attentionCount" INTEGER,
    "reportPayload" JSONB,
    "htmlBody" TEXT,
    "plainBody" TEXT
);
CREATE TABLE "ReportRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "reportType" TEXT NOT NULL,
    "scheduleId" TEXT,
    "title" TEXT NOT NULL,
    "eyebrow" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "mailboxFrom" TEXT NOT NULL,
    "mailboxTo" TEXT NOT NULL,
    "execution" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "deliveryStatus" TEXT NOT NULL,
    "skipReason" TEXT,
    "messageId" TEXT,
    "startedAtNs" BIGINT NOT NULL,
    "completedAtNs" BIGINT NOT NULL,
    "acceptedAtNs" BIGINT,
    "receivedAtNs" BIGINT NOT NULL,
    "prUrl" TEXT,
    "autoMergeEnabled" BOOLEAN,
    "workflowId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "temporalUrl" TEXT,
    "repoSha" TEXT,
    "findingCount" INTEGER NOT NULL,
    "actionableFindingCount" INTEGER NOT NULL,
    "failedCheckCount" INTEGER NOT NULL,
    "envelope" JSONB NOT NULL,
    "htmlBody" TEXT
);
CREATE TABLE "OpsFacet" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "generatedAtNs" BIGINT NOT NULL,
    "receivedAtNs" BIGINT NOT NULL,
    "payload" JSONB NOT NULL
);
`;

const PRECISE_NS = 1_786_212_000_123_456_789n;
const OCC_1 = `alert_${"1".repeat(32)}`;
const OCC_2 = `alert_${"2".repeat(32)}`;
const DEL_1 = "11111111-1111-4111-8111-111111111111";

function seedAlertTables(db: Database): void {
  const insertOcc = db.prepare(
    `INSERT INTO "AlertOccurrence" (
      "id","source","fingerprint","startedAtNs","openedAtNs","resolvedAtNs",
      "lastSeenAtNs","missingSinceNs","absentSnapshots","firstNotifiedAtNs",
      "haNotifiedAtNs","lifecycleState","suppressionState","resolutionSource",
      "alertname","namespace","severity","summary","generatorUrl","labels","annotations"
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  insertOcc.run(
    OCC_1,
    "alertmanager",
    "fp-disk-full",
    PRECISE_NS,
    PRECISE_NS,
    null,
    PRECISE_NS + 5_000_000_000n,
    null,
    0,
    PRECISE_NS + 1_000_000_000n,
    null,
    "open",
    "none",
    null,
    "DiskFull",
    "storage",
    "critical",
    "NVMe volume above 90%",
    "https://prometheus.tailnet-1a49.ts.net/graph",
    JSON.stringify({
      alertname: "DiskFull",
      severity: "critical",
      namespace: "storage",
    }),
    JSON.stringify({ summary: "NVMe volume above 90%" }),
  );
  insertOcc.run(
    OCC_2,
    "alertmanager",
    "fp-house-chore",
    PRECISE_NS + 10n,
    PRECISE_NS + 10n,
    PRECISE_NS + 600_000_000_000n,
    PRECISE_NS + 600_000_000_000n,
    null,
    0,
    null,
    PRECISE_NS + 20n,
    "resolved",
    "none",
    "webhook",
    "RoborockBinFull",
    null,
    "warning",
    "Empty Roborock dustbin",
    null,
    JSON.stringify({
      alertname: "RoborockBinFull",
      category: "household",
      severity: "warning",
    }),
    JSON.stringify({ summary: "Empty Roborock dustbin" }),
  );

  const insertEvent = db.prepare(
    `INSERT INTO "AlertEvent" ("id","occurrenceId","type","occurredAtNs","source","detail") VALUES (?,?,?,?,?,?)`,
  );
  insertEvent.run(
    `event_${"a".repeat(32)}`,
    OCC_1,
    "opened",
    PRECISE_NS,
    "webhook",
    JSON.stringify({ receiver: "alerts" }),
  );
  insertEvent.run(
    `event_${"b".repeat(32)}`,
    OCC_2,
    "resolved",
    PRECISE_NS + 600_000_000_000n,
    "webhook",
    null,
  );

  db.prepare(
    `INSERT INTO "WebhookDelivery" (
      "id","receivedAtNs","groupKey","status","receiver","truncatedAlerts",
      "notificationReason","payloadHash","occurrenceIds","rawPayload","rawExpiresAtNs"
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    DEL_1,
    PRECISE_NS + 1_000_000_000n,
    '{}:{alertname="DiskFull"}',
    "firing",
    "alerts",
    0,
    "initial",
    "f".repeat(64),
    JSON.stringify([OCC_1]),
    JSON.stringify({ version: "4", status: "firing" }),
    PRECISE_NS + 90n * 86_400_000_000_000n,
  );

  db.prepare(
    `INSERT INTO "AlertOccurrenceLabel" ("occurrenceId","key","value") VALUES (?,?,?)`,
  ).run(OCC_1, "alertname", "DiskFull");
  db.prepare(
    `INSERT INTO "AlertOccurrenceLabel" ("occurrenceId","key","value") VALUES (?,?,?)`,
  ).run(OCC_2, "category", "household");
  db.prepare(
    `INSERT INTO "WebhookDeliveryOccurrence" ("deliveryId","occurrenceId") VALUES (?,?)`,
  ).run(DEL_1, OCC_1);

  db.prepare(
    `INSERT INTO "SnapshotRun" ("id","startedAtNs","completedAtNs","status","activeCount","openedCount","resolvedCount","error") VALUES (?,?,?,?,?,?,?,?)`,
  ).run(
    "22222222-2222-4222-8222-222222222222",
    PRECISE_NS,
    PRECISE_NS + 2_000_000_000n,
    "success",
    1,
    1,
    0,
    null,
  );

  db.prepare(
    `INSERT INTO "EmailOutbox" (
      "id","createdAtNs","nextAttemptAtNs","sentAtNs","sendingAtNs","sendClaimId",
      "canceledAtNs","canceledBy","cancellationReason","attemptCount","messageId",
      "deliveryId","occurrenceIds","subject","htmlBody","plainBody","lastError"
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    "33333333-3333-4333-8333-333333333333",
    PRECISE_NS + 1_000_000_000n,
    PRECISE_NS + 1_000_000_000n,
    PRECISE_NS + 3_000_000_000n,
    null,
    null,
    null,
    null,
    null,
    1,
    "<alerts-cutover-test@sjer.red>",
    DEL_1,
    JSON.stringify([OCC_1]),
    "Critical: DiskFull",
    "<p>NVMe volume above 90%</p>",
    "NVMe volume above 90%\n",
    null,
  );

  db.prepare(
    `INSERT INTO "HomeAssistantOutbox" (
      "id","occurrenceId","action","notificationId","title","message",
      "createdAtNs","nextAttemptAtNs","sentAtNs","sendingAtNs","sendClaimId",
      "canceledAtNs","attemptCount","lastError"
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    "44444444-4444-4444-8444-444444444444",
    OCC_2,
    "notify",
    "hub-house-fp-house-chore",
    "[House] RoborockBinFull",
    "Empty Roborock dustbin",
    PRECISE_NS + 20n,
    PRECISE_NS + 20n,
    PRECISE_NS + 30n,
    null,
    null,
    null,
    1,
    null,
  );
}

function seedOpsAndReportTables(db: Database, now: Temporal.Instant): void {
  const snapFixture = fixtureOpsIngest("2026-11-24T18:00:00Z");
  const reportBatch = fixtureReportIngestBatch(now);
  const firstReport = reportBatch.items[0];
  if (firstReport === undefined) {
    throw new Error("Expected at least one fixture report item");
  }
  const scalars = toReportRunScalarFields(firstReport, now.epochNanoseconds);

  db.prepare(
    `INSERT INTO "OpsSnapshot" ("id","generatedAtNs","receivedAtNs","severity","payload") VALUES (?,?,?,?,?)`,
  ).run(
    "55555555-5555-4555-8555-555555555555",
    nanoseconds("2026-11-24T18:00:00Z"),
    nanoseconds("2026-11-24T18:00:02Z"),
    snapFixture.snapshot.severity,
    JSON.stringify(snapFixture.snapshot),
  );

  db.prepare(
    `INSERT INTO "ChangeEvent" ("id","source","externalId","service","kind","title","occurredAtNs","severity","url","receivedAtNs") VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    "66666666-6666-4666-8666-666666666666",
    "argocd",
    "rel-100",
    "alert-dashboard",
    "deploy",
    "Deployed alert-dashboard",
    nanoseconds("2026-11-24T17:30:00Z"),
    "info",
    "https://delivery.tailnet-1a49.ts.net/releases/100",
    nanoseconds("2026-11-24T18:00:02Z"),
  );

  db.prepare(
    `INSERT INTO "ViewerCursor" ("consumer","lastSeenAtNs","seenSignalIds") VALUES (?,?,?)`,
  ).run("web", PRECISE_NS + 99n, JSON.stringify(["sig-1", "sig-2"]));

  db.prepare(
    `INSERT INTO "DigestRun" (
      "id","kind","periodKey","status","skipReason","createdAtNs","claimedAtNs",
      "sentAtNs","attemptCount","messageId","subject","lastError","severity",
      "summary","needsMeCount","attentionCount","reportPayload","htmlBody","plainBody"
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    "77777777-7777-4777-8777-777777777777",
    "daily",
    "2026-11-24",
    "sent",
    null,
    PRECISE_NS,
    PRECISE_NS + 1n,
    PRECISE_NS + 2n,
    1,
    "<ops-digest-daily-2026-11-24@sjer.red>",
    "Daily digest: All clear",
    null,
    "ok",
    "All clear",
    0,
    0,
    null,
    "<p>Daily digest</p>",
    "Daily digest\n",
  );

  db.prepare(
    `INSERT INTO "ReportRun" (
      "id","reportType","scheduleId","title","eyebrow","subject","mailboxFrom",
      "mailboxTo","execution","verdict","deliveryStatus","skipReason","messageId",
      "startedAtNs","completedAtNs","acceptedAtNs","receivedAtNs","prUrl",
      "autoMergeEnabled","workflowId","runId","temporalUrl","repoSha",
      "findingCount","actionableFindingCount","failedCheckCount","envelope","htmlBody"
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    firstReport.report.reportRunId,
    scalars.reportType,
    scalars.scheduleId,
    scalars.title,
    scalars.eyebrow,
    scalars.subject,
    scalars.mailboxFrom,
    scalars.mailboxTo,
    scalars.execution,
    scalars.verdict,
    scalars.deliveryStatus,
    scalars.skipReason,
    scalars.messageId,
    scalars.startedAtNs,
    scalars.completedAtNs,
    scalars.acceptedAtNs,
    scalars.receivedAtNs,
    scalars.prUrl,
    scalars.autoMergeEnabled === null ? null : scalars.autoMergeEnabled ? 1 : 0,
    scalars.workflowId,
    scalars.runId,
    scalars.temporalUrl,
    scalars.repoSha,
    scalars.findingCount,
    scalars.actionableFindingCount,
    scalars.failedCheckCount,
    JSON.stringify(firstReport.report),
    firstReport.htmlBody ?? "<p>report</p>",
  );

  db.prepare(
    `INSERT INTO "OpsFacet" ("key","generatedAtNs","receivedAtNs","payload") VALUES (?,?,?,?)`,
  ).run(
    "renovate",
    nanoseconds("2026-11-24T18:00:00Z"),
    nanoseconds("2026-11-24T18:00:02Z"),
    JSON.stringify(FIXTURE_OPS_FACETS.renovate),
  );
}

function seedTracesSqlite(tracesPath: string, now: Temporal.Instant): void {
  const tracesStore = LlmTraceArchiveStore.open(tracesPath);
  const traceId = "abcdef0123456789abcdef0123456789";
  tracesStore.ingest({
    rows: [
      {
        s3Key: `llm/scout-backend/openai/2026/11/24/${traceId}-s1.json.gz`,
        traceId,
        spanId: "s1",
        capturedAtMs: now.epochMilliseconds - 60_000,
        service: "scout-backend",
        provider: "openai",
        callSite: "match-review",
        requestModel: "gpt-5.4",
        responseModel: "gpt-5.4",
        responseId: "resp_1",
        finishReason: "stop",
        inputTokens: 450,
        outputTokens: 130,
        cacheReadTokens: 200,
        cacheCreationTokens: 0,
        hasToolIo: true,
        bytesCompressed: 390,
        bytesUncompressed: 1400,
      },
      {
        s3Key: `llm/scout-backend/openai/2026/11/24/${traceId}-s2.json.gz`,
        traceId,
        spanId: "s2",
        capturedAtMs: now.epochMilliseconds - 55_000,
        service: "scout-backend",
        provider: "openai",
        callSite: "match-summary",
        requestModel: "gpt-5.4-mini",
        responseModel: "gpt-5.4-mini",
        responseId: "resp_2",
        finishReason: "error",
        inputTokens: 150,
        outputTokens: 40,
        cacheReadTokens: 0,
        cacheCreationTokens: 16,
        hasToolIo: false,
        bytesCompressed: 180,
        bytesUncompressed: 520,
      },
    ],
    watermarks: [
      {
        prefix: "llm/scout-backend/openai",
        lastDateKey: "2026/11/24",
        updatedAtMs: now.epochMilliseconds - 5000,
      },
    ],
  });
  tracesStore.close();
}

/**
 * Seeds a realistic legacy SQLite ledger + trace archive index with active
 * uncheckpointed WAL frames, then locks the directory (`0555`) and files
 * (`0444`) to simulate a Kubernetes `readOnly: true` PVC mount.
 */
async function createReadOnlyLegacySqliteFixture(): Promise<{
  readonly dir: string;
  readonly ledgerPath: string;
  readonly tracesPath: string;
  readonly cleanup: () => Promise<void>;
}> {
  const dir = await mkdtemp(path.join(tmpdir(), "hub-ro-sqlite-fixture-"));
  const ledgerPath = path.join(dir, "alert-dashboard.db");
  const tracesPath = path.join(dir, "llm-traces-index.db");
  const now = Temporal.Instant.from("2026-11-24T18:00:00Z");

  const db = new Database(ledgerPath, { create: true });
  db.run("PRAGMA journal_mode = WAL;");
  db.run("PRAGMA wal_autocheckpoint = 0;");
  db.run("PRAGMA foreign_keys = ON;");
  db.run(LEGACY_SQLITE_SCHEMA);
  seedAlertTables(db);
  seedOpsAndReportTables(db, now);

  // Write one extra facet while a read handle holds WAL open so `-wal` frames stay uncheckpointed.
  const walHold = new Database(ledgerPath, { readonly: true });
  walHold.query("SELECT 1").get();
  db.prepare(
    `INSERT INTO "OpsFacet" ("key","generatedAtNs","receivedAtNs","payload") VALUES (?,?,?,?)`,
  ).run(
    "github",
    nanoseconds("2026-11-24T18:00:00Z"),
    nanoseconds("2026-11-24T18:00:02Z"),
    JSON.stringify(FIXTURE_OPS_FACETS.github),
  );
  db.close(false);
  walHold.close(false);

  seedTracesSqlite(tracesPath, now);

  for (const base of [ledgerPath, tracesPath]) {
    for (const suffix of ["", "-wal", "-shm"] as const) {
      const target = `${base}${suffix}`;
      if (await Bun.file(target).exists()) {
        await chmod(target, 0o444);
      }
    }
  }
  await chmod(dir, 0o555);

  const cleanup = async (): Promise<void> => {
    await chmod(dir, 0o755);
    for (const base of [ledgerPath, tracesPath]) {
      for (const suffix of ["", "-wal", "-shm"] as const) {
        const target = `${base}${suffix}`;
        if (await Bun.file(target).exists()) {
          await chmod(target, 0o644);
        }
      }
    }
    await rm(dir, { recursive: true, force: true });
  };

  return { dir, ledgerPath, tracesPath, cleanup };
}

beforeAll(setupPostgresFixture, 60_000);
beforeEach(resetDatabase);
afterAll(teardownPostgresFixture, 60_000);

describe("Hub SQLite -> PostgreSQL 18 cutover importer and parity verifier", () => {
  it("imports a 0555/0444 read-only WAL SQLite ledger + trace index with full parity and skips idempotently on second run", async () => {
    const fixture = await createReadOnlyLegacySqliteFixture();
    try {
      const firstRun = await runHubSqliteCutover({
        databaseUrl: pgFixture.databaseUrl,
        ledgerPath: fixture.ledgerPath,
        tracesPath: fixture.tracesPath,
      });

      expect(firstRun.action).toBe("imported_and_verified");
      if (firstRun.action !== "imported_and_verified") {
        throw new Error("Expected imported_and_verified");
      }
      expect(firstRun.recordedMarker).toBe(true);
      expect(firstRun.parity.sqliteCounts).toEqual({
        AlertOccurrence: 2,
        AlertEvent: 2,
        WebhookDelivery: 1,
        AlertOccurrenceLabel: 2,
        WebhookDeliveryOccurrence: 1,
        SnapshotRun: 1,
        EmailOutbox: 1,
        HomeAssistantOutbox: 1,
        OpsSnapshot: 1,
        ChangeEvent: 1,
        ViewerCursor: 1,
        DigestRun: 1,
        ReportRun: 1,
        OpsFacet: 2,
        archived_spans: 2,
        archived_traces: 1,
        archive_watermarks: 1,
      });
      expect(firstRun.parity.postgresCounts).toEqual(
        firstRun.parity.sqliteCounts,
      );
      expect(firstRun.parity.readPathChecks.length).toBeGreaterThanOrEqual(8);

      // Verify exact 64-bit nanosecond precision (> 2^53) survived intact.
      const occ = await pgFixture.prisma.alertOccurrence.findUnique({
        where: { id: OCC_1 },
      });
      expect(occ?.startedAtNs).toBe(PRECISE_NS);

      // Second run must short-circuit via SqliteCutoverState without touching SQLite.
      const secondRun = await runHubSqliteCutover({
        databaseUrl: pgFixture.databaseUrl,
        ledgerPath: "/nonexistent/alert-dashboard.db",
        tracesPath: "/nonexistent/llm-traces-index.db",
      });
      expect(secondRun.action).toBe("skipped_already_completed");
    } finally {
      await fixture.cleanup();
    }
  });

  it("fails parity verification loudly on even a single-nanosecond or single-row tamper", async () => {
    const fixture = await createReadOnlyLegacySqliteFixture();
    try {
      const rehearsal = await runHubSqliteCutover({
        databaseUrl: pgFixture.databaseUrl,
        ledgerPath: fixture.ledgerPath,
        tracesPath: fixture.tracesPath,
        rehearsal: true,
      });
      expect(rehearsal.action).toBe("imported_and_verified");
      if (rehearsal.action !== "imported_and_verified") {
        throw new Error("Expected rehearsal import");
      }
      expect(rehearsal.recordedMarker).toBe(false);

      // Tamper with 1 nanosecond on AlertOccurrence.startedAtNs.
      await pgFixture.prisma.alertOccurrence.update({
        where: { id: OCC_1 },
        data: { startedAtNs: PRECISE_NS + 1n },
      });

      const ledger = await stageAndOpenSqlite(fixture.ledgerPath);
      const traces = await stageAndOpenSqlite(fixture.tracesPath);
      try {
        await expect(
          verifySqliteImportParity(pgFixture.prisma, { ledger, traces }),
        ).rejects.toThrow(/Parity mismatch at AlertOccurrence/u);

        // Restore timestamp, tamper with trace row count.
        await pgFixture.prisma.alertOccurrence.update({
          where: { id: OCC_1 },
          data: { startedAtNs: PRECISE_NS },
        });
        await pgFixture.prisma.archivedSpan.deleteMany();
        await expect(
          verifySqliteImportParity(pgFixture.prisma, { ledger, traces }),
        ).rejects.toThrow(/row count mismatch.*archived_spans/u);
      } finally {
        await Promise.all([ledger?.release(), traces?.release()]);
      }
    } finally {
      await fixture.cleanup();
    }
  });

  it("records empty_init cleanly on a fresh cluster with no SQLite files and skips on repeat", async () => {
    const first = await runHubSqliteCutover({
      databaseUrl: pgFixture.databaseUrl,
      ledgerPath: "/tmp/hub-definitely-missing-ledger.db",
      tracesPath: "/tmp/hub-definitely-missing-traces.db",
    });
    expect(first.action).toBe("empty_init");
    if (first.action !== "empty_init") throw new Error("Expected empty_init");
    expect(first.recordedMarker).toBe(true);

    const repeat = await runHubSqliteCutover({
      databaseUrl: pgFixture.databaseUrl,
      ledgerPath: "/tmp/hub-definitely-missing-ledger.db",
      tracesPath: "/tmp/hub-definitely-missing-traces.db",
    });
    expect(repeat.action).toBe("skipped_already_completed");
  });

  it("cleans up stale hub-sqlite-import-* staging dirs without touching sibling entries", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hub-cleanup-test-"));
    try {
      await mkdir(path.join(root, "hub-sqlite-import-old1"));
      await mkdir(path.join(root, "hub-sqlite-import-old2"));
      await mkdir(path.join(root, "keep-other-dir"));
      await Bun.write(path.join(root, "hub-sqlite-import-file"), "keep");

      const removed = await cleanupStaleStagingDirs(root);
      expect(removed).toBe(2);
      const entries = await readdir(root);
      const remaining = entries.toSorted();
      expect(remaining).toEqual(["hub-sqlite-import-file", "keep-other-dir"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
