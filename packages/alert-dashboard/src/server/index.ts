import { SQL } from "bun";
import * as Sentry from "@sentry/bun";
import {
  reportingOptionsFromEnv,
  reportRepeatingFailure,
} from "@shepherdjerred/bugsink-config/server";
import { migrateMerge } from "@shepherdjerred/merge/migrate";
import { runCliPrismaMigrations } from "@shepherdjerred/prisma-migrator";
import { z } from "zod";

import { runHubSqliteCutoverCli } from "#infrastructure/migration/sqlite-import";
import { bootAlertDashboardServer } from "#server/main";
import { reconcileAndPublish } from "#server/reconciliation";
import { serializedWorker } from "#server/serialized-worker";
import {
  resolveAlertDashboardMigrationsDir,
  resolveHubMergeMigrationsDir,
  resolveIncidentsMigrationsDir,
  resolveSecurityMigrationsDir,
  runAlertDashboardSmoke,
} from "#server/smoke";

async function startAlertDashboardMain(): Promise<void> {
  Sentry.init(reportingOptionsFromEnv());
  const running = await bootAlertDashboardServer();

  const runReconciliationWorker = serializedWorker(async () => {
    try {
      await reconcileAndPublish(
        running.service,
        running.changes,
        running.metrics,
      );
      await running.runHomeAssistantWorker();
    } catch (error) {
      reportRepeatingFailure("reconciliation_failed", error, {
        operation: "reconcile",
      });
    }
  });
  const runEmailWorker = serializedWorker(async () => {
    try {
      const processed = await running.service.drainEmailOutbox();
      if (processed > 0) {
        running.metrics.increment(
          "alert_dashboard_email_attempt_total",
          {},
          processed,
        );
        running.changes.publish("email");
      }
    } catch (error) {
      reportRepeatingFailure("email_worker_failed", error, {
        operation: "email-outbox",
      });
    }
  });

  void runReconciliationWorker();
  void running.runHomeAssistantWorker();
  // Process-local high-frequency loops: reconciliation feeds the in-process SSE
  // ChangeBus every 15s, and emailTimer drains the alert email outbox every 5s.
  // Hourly retention pruning is owned by Temporal Schedule `hub-retention-purge`
  // calling `POST /internal/v1/retention/purge`.
  const reconciliationTimer = setInterval(
    () => void runReconciliationWorker(),
    15_000,
  );
  const emailTimer = setInterval(() => void runEmailWorker(), 5000);

  async function shutdown(): Promise<void> {
    clearInterval(reconciliationTimer);
    clearInterval(emailTimer);
    await running.stop();
    await Sentry.close(2000);
  }

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

if (process.argv.includes("--smoke")) {
  const clientRoot = Bun.env["ALERT_DASHBOARD_CLIENT_ROOT"]?.trim();
  await runAlertDashboardSmoke(
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
  );
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "alert-dashboard",
    migrationsDir: resolveAlertDashboardMigrationsDir(),
  });
} else if (process.argv.includes("--migrate-incidents")) {
  await runCliPrismaMigrations({
    serviceName: "incidents",
    migrationsDir: resolveIncidentsMigrationsDir(),
    connectionStringEnvVars: ["INCIDENTS_DATABASE_URL", "DATABASE_URL"],
  });
} else if (process.argv.includes("--migrate-security")) {
  await runCliPrismaMigrations({
    serviceName: "security",
    migrationsDir: resolveSecurityMigrationsDir(),
    connectionStringEnvVars: ["SECURITY_DATABASE_URL", "DATABASE_URL"],
  });
} else if (process.argv.includes("--migrate-merge")) {
  const database = new SQL(
    z
      .string()
      .regex(/^postgres(?:ql)?:\/\//u)
      .parse(Bun.env["MERGE_DATABASE_URL"]),
  );
  try {
    await migrateMerge(database, resolveHubMergeMigrationsDir());
  } finally {
    await database.close();
  }
} else if (process.argv.includes("--import-sqlite")) {
  await runHubSqliteCutoverCli(
    process.argv.slice(2).filter((arg) => arg !== "--import-sqlite"),
  );
} else {
  await startAlertDashboardMain();
}
