import type { Database } from "bun:sqlite";
import { LlmTraceArchiveStore } from "@shepherdjerred/llm-observability/archive-index";

import type { PrismaClient } from "#generated/prisma/client/index.js";
import { PostgresLlmTraceArchiveStore } from "#infrastructure/postgres-trace-archive-store";
import { PrismaOpsRepository } from "#infrastructure/prisma-ops-repository";
import { PrismaAlertLedgerRepository } from "#infrastructure/prisma-repository";
import { PrismaReportRepository } from "#infrastructure/reports/prisma-report-repository";
import {
  ALL_HUB_TABLES,
  emptyTableCounts,
  readSqliteCounts,
  type HubTableCounts,
  type HubTableName,
  type StagedSqliteHandle,
} from "#infrastructure/migration/sqlite-staging";
import { readPostgresCounts } from "#infrastructure/migration/sqlite-to-postgres";
import {
  assertParityEqual,
  spotCheckAlertTables,
  spotCheckOpsAndReportTables,
  spotCheckTraceTables,
} from "#infrastructure/migration/verify-sqlite-rows";
import { systemClock } from "#shared/time";

export type ParityVerificationReport = {
  readonly sqliteCounts: HubTableCounts;
  readonly postgresCounts: HubTableCounts;
  readonly spotCheckedRows: Readonly<Record<HubTableName, number>>;
  readonly readPathChecks: readonly string[];
};

async function verifyAlertLedgerReadPaths(
  prisma: PrismaClient,
  db: Database,
  sqliteCounts: HubTableCounts,
  checks: string[],
): Promise<void> {
  const ledger = new PrismaAlertLedgerRepository(prisma);
  const nowNs = systemClock.now().epochNanoseconds;

  const summary = await ledger.summary();
  const totalSummaryOccurrences =
    summary.open +
    summary.resolved +
    summary.silenced +
    summary.inhibited +
    summary.unprocessed;
  assertParityEqual(
    "ledger.summary total occurrences",
    totalSummaryOccurrences,
    sqliteCounts.AlertOccurrence,
  );
  checks.push(`ledger.summary(total=${String(totalSummaryOccurrences)})`);

  const alertsPage = await ledger.listAlerts({ limit: 20 });
  assertParityEqual(
    "ledger.listAlerts count",
    alertsPage.items.length,
    Math.min(20, sqliteCounts.AlertOccurrence),
  );
  const firstAlert = alertsPage.items[0];
  if (firstAlert !== undefined) {
    await verifyAlertDetailReadPath(ledger, db, firstAlert.id, checks);
  }

  const eventsPage = await ledger.listEvents({ limit: 20 });
  assertParityEqual(
    "ledger.listEvents count",
    eventsPage.items.length,
    Math.min(20, sqliteCounts.AlertEvent),
  );
  checks.push(`ledger.listEvents(${String(eventsPage.items.length)})`);

  const status = await ledger.systemStatus(false, nowNs);
  assertParityEqual("ledger.systemStatus.database", status.database, "ok");
  checks.push("ledger.systemStatus");
}

async function verifyAlertDetailReadPath(
  ledger: PrismaAlertLedgerRepository,
  db: Database,
  alertId: Parameters<PrismaAlertLedgerRepository["getAlert"]>[0]["id"],
  checks: string[],
): Promise<void> {
  const detail = await ledger.getAlert({ id: alertId, limit: 20 });
  if (detail === null) {
    throw new Error(`ledger.getAlert returned null for ${alertId}`);
  }
  const expectedEvents = db
    .query<{ count: bigint }, [string]>(
      'SELECT COUNT(*) AS count FROM "AlertEvent" WHERE "occurrenceId" = ?',
    )
    .get(alertId);
  assertParityEqual(
    `ledger.getAlert(${alertId}).events.length`,
    detail.events.length,
    Number(expectedEvents?.count ?? 0n),
  );
  const expectedDeliveries = db
    .query<{ count: bigint }, [string]>(
      'SELECT COUNT(*) AS count FROM "WebhookDeliveryOccurrence" WHERE "occurrenceId" = ?',
    )
    .get(alertId);
  assertParityEqual(
    `ledger.getAlert(${alertId}).deliveries.length`,
    detail.deliveries.length,
    Math.min(20, Number(expectedDeliveries?.count ?? 0n)),
  );
  checks.push(`ledger.getAlert(${alertId})`);
}

async function verifyOpsReadPaths(
  prisma: PrismaClient,
  db: Database,
  sqliteCounts: HubTableCounts,
  checks: string[],
): Promise<void> {
  const ops = new PrismaOpsRepository(prisma);
  const latestSnap = await ops.latestSnapshot();
  if (sqliteCounts.OpsSnapshot > 0) {
    const expectedLatest = db
      .query<{ id: string }, []>(
        'SELECT "id" FROM "OpsSnapshot" ORDER BY "generatedAtNs" DESC, "id" DESC LIMIT 1',
      )
      .get();
    assertParityEqual(
      "ops.latestSnapshot.id",
      latestSnap?.id ?? null,
      expectedLatest?.id ?? null,
    );
  } else {
    assertParityEqual("ops.latestSnapshot", latestSnap, null);
  }
  checks.push(`ops.latestSnapshot(${latestSnap?.id ?? "none"})`);

  const allFacets = await ops.getAllFacets();
  const facetKeyCount = Object.keys(allFacets.facets).length;
  checks.push(`ops.getAllFacets(keys=${String(facetKeyCount)})`);

  const changes = await ops.listChanges({
    sinceNs: 0n,
    untilNs: 9_000_000_000_000_000_000n,
    limit: 20,
  });
  assertParityEqual(
    "ops.listChanges count",
    changes.length,
    Math.min(20, sqliteCounts.ChangeEvent),
  );
  checks.push(`ops.listChanges(${String(changes.length)})`);

  const webCursor = await ops.getCursor("web");
  const expectedWebCursor = db
    .query<{ lastSeenAtNs: bigint }, []>(
      'SELECT "lastSeenAtNs" FROM "ViewerCursor" WHERE "consumer" = \'web\'',
    )
    .get();
  assertParityEqual(
    "ops.getCursor(web).lastSeenAtNs",
    webCursor?.lastSeenAtNs ?? null,
    expectedWebCursor?.lastSeenAtNs ?? null,
  );
  checks.push("ops.getCursor(web)");
}

async function verifyReportReadPaths(
  prisma: PrismaClient,
  sqliteCounts: HubTableCounts,
  checks: string[],
): Promise<void> {
  const reports = new PrismaReportRepository(prisma);
  const reportRuns = await reports.listReportRuns({ limit: 20 });
  assertParityEqual(
    "reports.listReportRuns count",
    reportRuns.length,
    Math.min(20, sqliteCounts.ReportRun),
  );
  const digestRuns = await reports.listDigestRuns({ limit: 20 });
  assertParityEqual(
    "reports.listDigestRuns count",
    digestRuns.length,
    Math.min(20, sqliteCounts.DigestRun),
  );
  const incidentMails = await reports.listIncidentMails({ limit: 20 });
  assertParityEqual(
    "reports.listIncidentMails count",
    incidentMails.length,
    Math.min(20, sqliteCounts.EmailOutbox),
  );
  checks.push(
    `reports(runs=${String(reportRuns.length)},digests=${String(digestRuns.length)},mail=${String(incidentMails.length)})`,
  );
}

async function verifyLedgerReadPaths(
  prisma: PrismaClient,
  db: Database,
  sqliteCounts: HubTableCounts,
  checks: string[],
): Promise<void> {
  await verifyAlertLedgerReadPaths(prisma, db, sqliteCounts, checks);
  await verifyOpsReadPaths(prisma, db, sqliteCounts, checks);
  await verifyReportReadPaths(prisma, sqliteCounts, checks);
}

async function verifyTraceReadPaths(
  prisma: PrismaClient,
  tracesHandle: StagedSqliteHandle,
  checks: string[],
): Promise<void> {
  const pgStore = new PostgresLlmTraceArchiveStore(prisma);
  const sqliteStore = LlmTraceArchiveStore.open(tracesHandle.stagedPath);
  try {
    const pgWatermarks = await pgStore.watermarks();
    const sqliteWatermarks = sqliteStore.watermarks();
    assertParityEqual("traces.watermarks", pgWatermarks, sqliteWatermarks);
    checks.push(
      `traces.watermarks(traces=${String(pgWatermarks.totalTraces)},spans=${String(pgWatermarks.totalSpans)})`,
    );

    const pgFacets = await pgStore.facets();
    const sqliteFacets = sqliteStore.facets();
    assertParityEqual("traces.facets", pgFacets, sqliteFacets);
    checks.push(
      `traces.facets(services=${String(pgFacets.services.length)},models=${String(pgFacets.models.length)})`,
    );

    const maxStartedRow = tracesHandle.db
      .query<{ latest: bigint | null }, []>(
        "SELECT MAX(started_at_ms) AS latest FROM archived_traces",
      )
      .get();
    const referenceNowMs =
      maxStartedRow?.latest === null || maxStartedRow?.latest === undefined
        ? systemClock.now().epochMilliseconds
        : Number(maxStartedRow.latest) + 60_000;

    const searchQuery = {
      source: "archive",
      range: "365d",
      status: "all",
      limit: 25,
    } as const;
    const pgSearch = await pgStore.searchTraces(searchQuery, referenceNowMs);
    const sqliteSearch = sqliteStore.searchTraces(searchQuery, referenceNowMs);
    assertParityEqual("traces.searchTraces(365d)", pgSearch, sqliteSearch);
    checks.push(`traces.searchTraces(${String(pgSearch.items.length)})`);

    const sampledIds = pgSearch.items.slice(0, 5).map((item) => item.traceId);
    if (sampledIds.length > 0) {
      const pgSummaries = await pgStore.summariesByTraceIds(sampledIds);
      const sqliteSummaries = sqliteStore.summariesByTraceIds(sampledIds);
      assertParityEqual(
        "traces.summariesByTraceIds",
        Object.fromEntries(pgSummaries),
        Object.fromEntries(sqliteSummaries),
      );
      for (const traceId of sampledIds) {
        const pgSpans = await pgStore.spansForTrace(traceId);
        const sqliteSpans = sqliteStore.spansForTrace(traceId);
        assertParityEqual(
          `traces.spansForTrace(${traceId})`,
          pgSpans,
          sqliteSpans,
        );
      }
      checks.push(`traces.spansForTrace(${String(sampledIds.length)} traces)`);
    }
  } finally {
    sqliteStore.close();
  }
}

/**
 * Verifies exact row counts across all 17 Hub tables, field-by-field content
 * spot-checks across every non-empty table, and Hub's own read-path queries
 * against PostgreSQL. Throws on any mismatch.
 */
export async function verifySqliteImportParity(
  prisma: PrismaClient,
  snapshots: {
    readonly ledger: StagedSqliteHandle | null;
    readonly traces: StagedSqliteHandle | null;
  },
): Promise<ParityVerificationReport> {
  const sqliteCounts = readSqliteCounts(snapshots);
  const postgresCounts = await readPostgresCounts(prisma);

  const countMismatches: string[] = [];
  for (const table of ALL_HUB_TABLES) {
    if (sqliteCounts[table] !== postgresCounts[table]) {
      countMismatches.push(
        `${table}: sqlite=${String(sqliteCounts[table])} postgres=${String(postgresCounts[table])}`,
      );
    }
  }
  if (countMismatches.length > 0) {
    throw new Error(
      `SQLite -> PostgreSQL row count mismatch: ${countMismatches.join("; ")}`,
    );
  }

  const spotCheckedRows = emptyTableCounts();
  if (snapshots.ledger !== null) {
    await spotCheckAlertTables(prisma, snapshots.ledger.db, spotCheckedRows);
    await spotCheckOpsAndReportTables(
      prisma,
      snapshots.ledger.db,
      spotCheckedRows,
    );
  }
  if (snapshots.traces !== null) {
    await spotCheckTraceTables(prisma, snapshots.traces.db, spotCheckedRows);
  }

  const readPathChecks: string[] = [];
  if (snapshots.ledger !== null) {
    await verifyLedgerReadPaths(
      prisma,
      snapshots.ledger.db,
      sqliteCounts,
      readPathChecks,
    );
  }
  if (snapshots.traces !== null) {
    await verifyTraceReadPaths(prisma, snapshots.traces, readPathChecks);
  }

  return {
    sqliteCounts,
    postgresCounts,
    spotCheckedRows,
    readPathChecks,
  };
}
