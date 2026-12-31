import { reportRepeatingFailure } from "@shepherdjerred/bugsink-config/server";
import { buildServerThemeCookie } from "@shepherdjerred/console-server";
import type { Env, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

import type { AlertService } from "#application/alert-service";
import type { OpsService } from "#application/ops-service";
import { hasBearer } from "#server/bearer";
import type { ChangeBus } from "#server/change-bus";
import type { Metrics } from "#server/metrics";
import type { ServerModule } from "#server/platform/module";
import {
  AlertDetailInputSchema,
  AlertListInputSchema,
  AlertOccurrenceIdSchema,
  EventListInputSchema,
  SummaryInputSchema,
} from "#shared/schema";
import { instantTextToEpochNanoseconds } from "#shared/time";

export type CoreRoutesOptions = {
  readonly service: AlertService;
  readonly ops: OpsService;
  readonly changes: ChangeBus;
  readonly metrics: Metrics;
  readonly webhookToken: string;
  readonly opsIngestToken: string;
  readonly onWebhookIngested?: (() => void) | undefined;
  readonly modules?: readonly ServerModule[] | undefined;
};

const LabelFilterSchema = z
  .string()
  .regex(/^[^:]+:.+$/u, "Expected a non-empty key:value label filter");

function parseLabels(
  values: readonly string[],
): Record<string, string> | undefined {
  if (values.length === 0) return undefined;
  return Object.fromEntries(
    values.map((value) => {
      const parsed = LabelFilterSchema.safeParse(value);
      if (!parsed.success) throw parsed.error;
      const separator = parsed.data.indexOf(":");
      return [
        parsed.data.slice(0, separator),
        parsed.data.slice(separator + 1),
      ];
    }),
  );
}

export function registerCoreRoutes<E extends Env>(
  app: Hono<E>,
  options: CoreRoutesOptions,
): void {
  app.get("/healthz", (context) => context.json({ status: "ok" }));
  app.get("/readyz", async (context) => {
    const ready = await options.service.databaseReady();
    return ready
      ? context.json({ status: "ok" })
      : context.json({ status: "error" }, 503);
  });

  app.get("/metrics", async (context) => {
    const [summary, status] = await Promise.all([
      options.service.summary(),
      options.service.systemStatus(),
    ]);
    options.metrics.gauge("alert_dashboard_open_alerts", summary.critical, {
      severity: "critical",
    });
    options.metrics.gauge("alert_dashboard_open_alerts", summary.warning, {
      severity: "warning",
    });
    options.metrics.gauge("alert_dashboard_open_alerts", summary.info, {
      severity: "info",
    });
    // Outbox depth and age alone cannot tell a stuck sender from a sender that
    // is switched off, and the rows keep their original timestamps either way.
    // Publishing the switch lets the alert rules separate the two.
    options.metrics.gauge(
      "alert_dashboard_email_enabled",
      status.emailEnabled ? 1 : 0,
    );
    options.metrics.gauge(
      "alert_dashboard_email_outbox_depth",
      status.pendingEmails,
    );
    options.metrics.gauge(
      "alert_dashboard_failed_email_outbox_depth",
      status.failedEmails,
    );
    options.metrics.gauge(
      "alert_dashboard_oldest_pending_email_timestamp_seconds",
      status.oldestPendingEmailAt === null
        ? 0
        : Number(
            instantTextToEpochNanoseconds(status.oldestPendingEmailAt) /
              1_000_000_000n,
          ),
    );
    const lastIngestAtNs = await options.ops.lastIngestAtNs();
    options.metrics.gauge(
      "alert_dashboard_ops_last_ingest_timestamp_seconds",
      lastIngestAtNs === null ? 0 : Number(lastIngestAtNs / 1_000_000_000n),
    );
    options.metrics.gauge(
      "alert_dashboard_last_reconciliation_timestamp_seconds",
      summary.lastReconciledAt === null
        ? 0
        : Number(
            instantTextToEpochNanoseconds(summary.lastReconciledAt) /
              1_000_000_000n,
          ),
    );
    const moduleMetrics = await Promise.all(
      (options.modules ?? []).map(async (module) => {
        if (module.metrics === undefined) return "";
        try {
          return await module.metrics();
        } catch (error) {
          reportRepeatingFailure("module_metrics_failed", error, {
            operation: `module-metrics:${module.id}`,
            module: module.id,
          });
          return "";
        }
      }),
    );
    const rendered = [
      options.metrics.render(),
      ...moduleMetrics.filter((chunk) => chunk.trim().length > 0),
    ].join("");
    return context.text(rendered, 200, {
      "Content-Type": "text/plain; version=0.0.4",
    });
  });

  app.post(
    "/internal/v1/alertmanager/events",
    bodyLimit({
      maxSize: 2 * 1024 * 1024,
      onError: (context) => context.json({ error: "Payload too large" }, 413),
    }),
    async (context) => {
      if (
        !hasBearer(
          context.req.header("authorization"),
          options.webhookToken,
          "alertmanager-webhook-auth",
        )
      ) {
        options.metrics.increment("alert_dashboard_webhook_total", {
          result: "unauthorized",
        });
        return context.json({ error: "Unauthorized" }, 401);
      }
      const rawBody = await context.req.text();
      try {
        const result = await options.service.ingestWebhook(rawBody);
        options.metrics.increment("alert_dashboard_webhook_total", {
          result: "accepted",
        });
        options.changes.publish("webhook");
        options.onWebhookIngested?.();
        return context.json(result, 202);
      } catch (error) {
        options.metrics.increment("alert_dashboard_webhook_total", {
          result: "error",
        });
        throw error;
      }
    },
  );

  app.post("/internal/v1/retention/purge", async (context) => {
    if (
      !hasBearer(
        context.req.header("authorization"),
        options.opsIngestToken,
        "retention-purge-auth",
      )
    ) {
      return context.json({ error: "Unauthorized" }, 401);
    }
    const purged = await options.service.purgeExpiredRecords();
    if (purged.webhookDeliveries > 0 || purged.snapshotRuns > 0) {
      options.changes.publish("retention");
    }
    return context.json(purged);
  });

  app.get("/api/v1/summary", async (context) => {
    const input = SummaryInputSchema.parse(context.req.query());
    return context.json(await options.service.summary(input));
  });
  app.get("/api/v1/alerts", async (context) => {
    const query = context.req.query();
    const input = AlertListInputSchema.parse({
      ...query,
      limit: query["limit"] === undefined ? undefined : Number(query["limit"]),
      label: parseLabels(context.req.queries("label") ?? []),
    });
    return context.json(await options.service.listAlerts(input));
  });
  app.get("/api/v1/alerts/:id", async (context) => {
    const query = context.req.query();
    const input = AlertDetailInputSchema.parse({
      ...query,
      id: AlertOccurrenceIdSchema.parse(context.req.param("id")),
      limit: query["limit"] === undefined ? undefined : Number(query["limit"]),
    });
    const alert = await options.service.getAlert(input);
    return alert === null
      ? context.json({ error: "Not found" }, 404)
      : context.json(alert);
  });
  app.get("/api/v1/events", async (context) => {
    const query = context.req.query();
    const input = EventListInputSchema.parse({
      ...query,
      limit: query["limit"] === undefined ? undefined : Number(query["limit"]),
    });
    return context.json(await options.service.listEvents(input));
  });

  app.post("/api/theme", async (context) => {
    const parsed = z
      .object({ theme: z.enum(["system", "light", "dark"]) })
      .safeParse(await context.req.json().catch(() => null));
    if (!parsed.success) {
      return context.json({ error: "Invalid theme preference" }, 400);
    }
    const url = new URL(context.req.url);
    const cookie = buildServerThemeCookie({
      theme: parsed.data.theme,
      hostname: context.req.header("host") ?? url.hostname,
      secure:
        url.protocol === "https:" ||
        context.req.header("x-forwarded-proto") === "https",
    });
    context.header("Set-Cookie", cookie);
    return context.body(null, 204);
  });
}
