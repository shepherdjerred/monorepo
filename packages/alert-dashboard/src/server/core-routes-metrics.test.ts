import { Temporal } from "@js-temporal/polyfill";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import { AlertService } from "#application/alert-service";
import type {
  AlertmanagerPort,
  MailPort,
  PreviewPort,
} from "#application/ports";
import { ChangeBus } from "#server/change-bus";
import { registerCoreRoutes } from "#server/core-routes";
import { Metrics } from "#server/metrics";
import type { ServerModule } from "#server/platform/module";
import { SummarySchema, SystemStatusSchema } from "#shared/schema";
import { readinessOnlyLedger, unexpected } from "#test-fixtures/alert-ledger";
import { createOpsFixture } from "#test-fixtures/ops-services";

const NOW = Temporal.Instant.from("2026-12-22T12:00:00Z");

function makeCoreMetricsApp(modules?: readonly ServerModule[]): Hono {
  const clock = { now: () => NOW };
  const repository = readinessOnlyLedger();
  repository.summary = () =>
    Promise.resolve(
      SummarySchema.parse({
        open: 0,
        resolved: 0,
        critical: 0,
        warning: 0,
        info: 0,
        silenced: 0,
        inhibited: 0,
        unprocessed: 0,
        lastReconciledAt: NOW.toString(),
      }),
    );
  repository.systemStatus = () =>
    Promise.resolve(
      SystemStatusSchema.parse({
        database: "ok",
        alertmanager: "ok",
        grafana: "ok",
        mail: "disabled",
        emailEnabled: false,
        pendingEmails: 0,
        failedEmails: 0,
        oldestPendingEmailAt: null,
        oldestPendingEmailAgeSeconds: null,
        lastReconciledAt: NOW.toString(),
        lastEmailAttemptAt: null,
        lastEmailFailureAt: null,
        homeAssistant: "disabled",
      }),
    );
  const alertmanager: AlertmanagerPort = { activeAlerts: unexpected };
  const mail: MailPort = { send: unexpected };
  const previews: PreviewPort = {
    health: unexpected,
    previews: unexpected,
  };
  const service = new AlertService({
    repository,
    alertmanager,
    mail,
    previews,
    clock,
    emailEnabled: false,
  });
  const { ops } = createOpsFixture(clock);
  const app = new Hono();
  registerCoreRoutes(app, {
    service,
    ops,
    changes: new ChangeBus(),
    metrics: new Metrics(),
    webhookToken: "test-webhook-token-32-characters-long",
    opsIngestToken: "test-ops-ingest-token-32-characters",
    ...(modules === undefined ? {} : { modules }),
  });
  return app;
}

describe("core /metrics route with module metrics", () => {
  it("appends Merge module Prometheus metrics when mounted", async () => {
    const mergeModule: ServerModule = {
      id: "merge",
      register: () => {
        // Not exercised by /metrics.
      },
      metrics: () =>
        Promise.resolve(
          [
            "# TYPE merge_queue_batches gauge",
            'merge_queue_batches{state="queued"} 2',
            "# TYPE merge_train_flake_retries_total counter",
            "merge_train_flake_retries_total 1",
          ].join("\n") + "\n",
        ),
    };
    const app = makeCoreMetricsApp([mergeModule]);

    const response = await app.request("/metrics");
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain(
      'alert_dashboard_open_alerts{severity="critical"} 0',
    );
    expect(body).toContain('merge_queue_batches{state="queued"} 2');
    expect(body).toContain("merge_train_flake_retries_total 1");
  });

  it("stays non-fatal when Merge module is absent or its metrics query fails", async () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => {
      // Suppress expected warning log in test output.
    });
    try {
      const absentApp = makeCoreMetricsApp();
      const absentResponse = await absentApp.request("/metrics");
      expect(absentResponse.status).toBe(200);
      expect(await absentResponse.text()).toContain(
        "alert_dashboard_email_enabled 0",
      );

      const brokenModule: ServerModule = {
        id: "merge",
        register: () => {
          // Not exercised by /metrics.
        },
        metrics: () => Promise.reject(new Error("merge db offline")),
      };
      const brokenApp = makeCoreMetricsApp([brokenModule]);
      const brokenResponse = await brokenApp.request("/metrics");
      expect(brokenResponse.status).toBe(200);
      const body = await brokenResponse.text();
      expect(body).toContain("alert_dashboard_email_enabled 0");
      expect(body).not.toContain("merge_queue_batches");
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});
