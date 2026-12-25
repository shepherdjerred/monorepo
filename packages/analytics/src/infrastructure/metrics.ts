import { createConsoleRegistry } from "@shepherdjerred/console-server";
import { Counter, Histogram, type Registry } from "prom-client";

export type AnalyticsMetrics = {
  readonly register: Registry;
  readonly ingestEventsTotal: Counter<"status" | "source">;
  readonly ingestBatchSize: Histogram;
  readonly queryDurationSeconds: Histogram<"procedure">;
  readonly sqlQueriesTotal: Counter<"status">;
  readonly pinterestSyncRowsTotal: Counter<"kind">;
  readonly consoleTelemetryIssuesTotal: Counter<"console" | "reason">;
};

export function createAnalyticsMetrics(
  register: Registry = createConsoleRegistry("analytics"),
): AnalyticsMetrics {
  const ingestEventsTotal = new Counter({
    name: "analytics_ingest_events_total",
    help: "Total analytics events processed at ingest by status and source",
    labelNames: ["status", "source"] as const,
    registers: [register],
  });

  const ingestBatchSize = new Histogram({
    name: "analytics_ingest_batch_size",
    help: "Number of events per ingest request batch",
    buckets: [1, 5, 10, 25, 50, 100, 250, 500],
    registers: [register],
  });

  const queryDurationSeconds = new Histogram({
    name: "analytics_query_duration_seconds",
    help: "Execution duration of analytics query procedures in seconds",
    labelNames: ["procedure"] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [register],
  });

  const sqlQueriesTotal = new Counter({
    name: "analytics_sql_queries_total",
    help: "Total SQL explorer queries executed by outcome status",
    labelNames: ["status"] as const,
    registers: [register],
  });

  const pinterestSyncRowsTotal = new Counter({
    name: "analytics_pinterest_sync_rows_total",
    help: "Total Pinterest Ads rows upserted via internal sync",
    labelNames: ["kind"] as const,
    registers: [register],
  });

  const consoleTelemetryIssuesTotal = new Counter({
    name: "analytics_console_telemetry_issues_total",
    help: "Console telemetry events dropped, and names stored as unknown, by console and reason",
    labelNames: ["console", "reason"] as const,
    registers: [register],
  });

  return {
    register,
    ingestEventsTotal,
    ingestBatchSize,
    queryDurationSeconds,
    sqlQueriesTotal,
    pinterestSyncRowsTotal,
    consoleTelemetryIssuesTotal,
  };
}
