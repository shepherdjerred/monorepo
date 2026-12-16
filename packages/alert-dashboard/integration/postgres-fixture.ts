import path from "node:path";
import {
  currentDatabaseOwner,
  databaseUrlFromAdmin,
  ensureSharedPostgres,
  envWithPostgresBin,
  ownerCommentSql,
  psqlMaintenanceCommandsAsync,
  runCommandAsync,
} from "@shepherdjerred/test-postgres";
import { z } from "zod";

import type { PrismaClient } from "#generated/prisma/client/index.js";
import type { IngestWebhookInput } from "#application/ports";
import { PostgresLlmTraceArchiveStore } from "#infrastructure/postgres-trace-archive-store";
import { createPrismaClient } from "#infrastructure/prisma-client";
import { PrismaOpsRepository } from "#infrastructure/prisma-ops-repository";
import { PrismaAlertLedgerRepository } from "#infrastructure/prisma-repository";
import { PrismaReportRepository } from "#infrastructure/reports/prisma-report-repository";
import {
  AlertmanagerWebhookSchema,
  JsonObjectSchema,
  type AlertmanagerSnapshotAlert,
} from "#shared/schema";
import { InstantTextSchema, instantTextToEpochNanoseconds } from "#shared/time";

const PACKAGE_DIR = path.resolve(import.meta.dir, "..");

export const IndexRowSchema = z.array(z.object({ indexname: z.string() }));

async function deployHubSchema(url: string): Promise<void> {
  const result = await runCommandAsync(["bun", "run", "migrate:deploy"], {
    cwd: PACKAGE_DIR,
    env: envWithPostgresBin({ DATABASE_URL: url }),
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `Hub Prisma migration failed (exit ${String(result.exitCode)}): ${result.stderr || result.stdout}`,
    );
  }
}

/**
 * Allocates an isolated database on the shared test PostgreSQL 18 instance with
 * Hub's Prisma migrations applied for extended-tier integration tests.
 */
export async function createMigratedHubTestDatabase(): Promise<{
  readonly databaseUrl: string;
  readonly drop: () => Promise<void>;
}> {
  const shared = ensureSharedPostgres();
  const dbName = `hub_test_${crypto.randomUUID().replaceAll("-", "")}`;
  const url = databaseUrlFromAdmin(shared.superUrl, dbName);
  const drop = async (): Promise<void> => {
    await psqlMaintenanceCommandsAsync(
      [`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`],
      { adminUrl: shared.superUrl },
    );
  };

  await psqlMaintenanceCommandsAsync(
    [
      `CREATE DATABASE "${dbName}"`,
      ownerCommentSql(dbName, currentDatabaseOwner()),
    ],
    { adminUrl: shared.superUrl },
  );

  try {
    await deployHubSchema(url);
  } catch (error) {
    await drop();
    throw error;
  }

  return { databaseUrl: url, drop };
}

type FixtureHandles = {
  readonly databaseUrl: string;
  readonly prisma: PrismaClient;
  readonly repository: PrismaAlertLedgerRepository;
  readonly opsRepository: PrismaOpsRepository;
  readonly reportRepository: PrismaReportRepository;
  readonly traceArchiveStore: PostgresLlmTraceArchiveStore;
  readonly drop: () => Promise<void>;
};

let active: FixtureHandles | undefined;

function requireFixture(): FixtureHandles {
  if (active === undefined) {
    throw new Error(
      "PostgreSQL test fixture is not initialized; call setupPostgresFixture() in beforeAll",
    );
  }
  return active;
}

export const pgFixture = {
  get databaseUrl(): string {
    return requireFixture().databaseUrl;
  },
  get prisma(): PrismaClient {
    return requireFixture().prisma;
  },
  get repository(): PrismaAlertLedgerRepository {
    return requireFixture().repository;
  },
  get opsRepository(): PrismaOpsRepository {
    return requireFixture().opsRepository;
  },
  get reportRepository(): PrismaReportRepository {
    return requireFixture().reportRepository;
  },
  get traceArchiveStore(): PostgresLlmTraceArchiveStore {
    return requireFixture().traceArchiveStore;
  },
};

export async function setupPostgresFixture(): Promise<void> {
  const allocated = await createMigratedHubTestDatabase();
  const client = createPrismaClient(allocated.databaseUrl);
  active = {
    databaseUrl: allocated.databaseUrl,
    prisma: client,
    repository: new PrismaAlertLedgerRepository(client),
    opsRepository: new PrismaOpsRepository(client),
    reportRepository: new PrismaReportRepository(client),
    traceArchiveStore: new PostgresLlmTraceArchiveStore(client),
    drop: allocated.drop,
  };
  await client.$queryRaw`SELECT 1`;
}

export async function resetDatabase(): Promise<void> {
  const { prisma } = requireFixture();
  await prisma.$transaction([
    prisma.webhookDeliveryOccurrence.deleteMany(),
    prisma.alertOccurrenceLabel.deleteMany(),
    prisma.alertEvent.deleteMany(),
    prisma.emailOutbox.deleteMany(),
    prisma.homeAssistantOutbox.deleteMany(),
    prisma.webhookDelivery.deleteMany(),
    prisma.snapshotRun.deleteMany(),
    prisma.alertOccurrence.deleteMany(),
    prisma.opsSnapshot.deleteMany(),
    prisma.changeEvent.deleteMany(),
    prisma.viewerCursor.deleteMany(),
    prisma.digestRun.deleteMany(),
    prisma.reportRun.deleteMany(),
    prisma.opsFacet.deleteMany(),
    prisma.archivedSpan.deleteMany(),
    prisma.archivedTrace.deleteMany(),
    prisma.archiveWatermark.deleteMany(),
    prisma.sqliteCutoverState.deleteMany(),
  ]);
}

export async function teardownPostgresFixture(): Promise<void> {
  if (active === undefined) return;
  const current = active;
  active = undefined;
  await current.prisma.$disconnect();
  await current.drop();
}

export function nanoseconds(value: string): bigint {
  return instantTextToEpochNanoseconds(InstantTextSchema.parse(value));
}

export function webhook(
  fingerprint: string,
  status: "firing" | "resolved",
  startsAt = "2026-08-08T18:00:00Z",
  severity: "warning" | "info" = "warning",
) {
  return AlertmanagerWebhookSchema.parse({
    version: "4",
    groupKey: '{}:{alertname="DiskFull"}',
    truncatedAlerts: 0,
    status,
    receiver: "alert-dashboard",
    groupLabels: { alertname: "DiskFull" },
    commonLabels: { alertname: "DiskFull", severity },
    commonAnnotations: { summary: "Disk is full" },
    externalURL: "https://alertmanager.tailnet-1a49.ts.net",
    alerts: [
      {
        status,
        labels: {
          alertname: "DiskFull",
          severity,
          namespace: "storage",
        },
        annotations: { summary: "Disk is full" },
        startsAt,
        endsAt:
          status === "resolved"
            ? "2026-08-08T18:10:00Z"
            : "0001-01-01T00:00:00Z",
        generatorURL: "https://prometheus.tailnet-1a49.ts.net/graph?g0.expr=up",
        fingerprint,
      },
    ],
  });
}

/**
 * A `TemporalWorkflowFailed` webhook — the alert family the incident-email
 * cancellation path keys on. Re-labels the generic {@link webhook} fixture so
 * the cancellation tests share one definition of that alert.
 */
export function temporalFailureWebhook(
  fingerprint: string,
): ReturnType<typeof webhook> {
  const base = webhook(fingerprint, "firing");
  return AlertmanagerWebhookSchema.parse({
    ...base,
    groupKey: '{}:{alertname="TemporalWorkflowFailed"}',
    groupLabels: { alertname: "TemporalWorkflowFailed" },
    commonLabels: {
      alertname: "TemporalWorkflowFailed",
      severity: "warning",
    },
    alerts: base.alerts.map((alert) => ({
      ...alert,
      labels: { ...alert.labels, alertname: "TemporalWorkflowFailed" },
    })),
  });
}

export function input(
  payload: ReturnType<typeof webhook>,
  receivedAt: string,
  emailEnabled = true,
): IngestWebhookInput {
  const receivedAtNs = nanoseconds(receivedAt);
  return {
    payload,
    rawPayload: JsonObjectSchema.parse(payload),
    payloadHash: "a".repeat(64),
    receivedAtNs,
    rawExpiresAtNs: receivedAtNs + 1_000_000_000n,
    emailEnabled,
  };
}

export async function reconcileSnapshotAbsence(
  alert: AlertmanagerSnapshotAlert,
  startNs: bigint,
): Promise<void> {
  const { repository } = requireFixture();
  const minute = 60_000_000_000n;
  const missingGraceNs = 5n * minute;
  for (const [offsetNs, alerts] of [
    [0n, [alert]],
    [minute, []],
    [7n * minute, []],
  ] as const) {
    const atNs = startNs + offsetNs;
    await repository.reconcileSnapshot({
      alerts,
      startedAtNs: atNs,
      completedAtNs: atNs,
      missingGraceNs,
    });
  }
}
