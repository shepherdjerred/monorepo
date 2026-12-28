import {
  context,
  propagation,
  SpanKind,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";
import { collectDefaultMetrics, Counter, Gauge, Registry } from "prom-client";
import type { Bootstrap } from "#infrastructure/config.ts";
import type { MetricsSnapshot } from "#infrastructure/repository-types.ts";

const SERVICE_NAME = "errors";
const errorsTracer = trace.getTracer(SERVICE_NAME);

const KNOWN_IGNORED_ITEM_TYPES: ReadonlySet<string> = new Set([
  "session",
  "sessions",
  "client_report",
  "transaction",
  "span",
  "log",
  "attachment",
  "check_in",
  "profile",
  "replay_event",
  "replay_recording",
  "user_report",
  "feedback",
  "metric",
  "empty",
]);

const LOST_EVENT_STATUSES = ["error", "rejected", "rate_limited", "disabled"];

export function normalizeIgnoredItemType(itemType: string): string {
  return KNOWN_IGNORED_ITEM_TYPES.has(itemType) ? itemType : "other";
}

export type ErrorsMetrics = {
  readonly register: Registry;
  readonly bugsinkIssuesUnresolved: Gauge<"project">;
  readonly bugsinkProjectDigestedEvents: Gauge<"project">;
  readonly ingestEventsTotal: Counter<"status">;
  readonly ingestIgnoredItemsTotal: Counter<"project" | "item_type">;
  readonly issueChangesTotal: Counter<"project" | "change">;
  readonly metricsSnapshotRefreshErrorsTotal: Counter;
  readonly metricsSnapshotStale: Gauge;
  readonly outboxPending: Gauge;
  readonly canonicalProjectConflicts: Gauge;
  readonly refreshFromSnapshot: (snapshot: MetricsSnapshot) => void;
};

export function createErrorsMetrics(
  register: Registry = new Registry(),
): ErrorsMetrics {
  register.setDefaultLabels({ service: SERVICE_NAME });
  collectDefaultMetrics({ register, prefix: "errors_" });

  const bugsinkIssuesUnresolved = new Gauge({
    name: "bugsink_issues_unresolved",
    help: "Unresolved, unmuted error issues by project slug",
    labelNames: ["project"] as const,
    registers: [register],
  });

  const bugsinkProjectDigestedEvents = new Gauge({
    name: "bugsink_project_digested_events",
    help: "Total digested error events by project slug",
    labelNames: ["project"] as const,
    registers: [register],
  });

  const ingestEventsTotal = new Counter({
    name: "errors_ingest_events_total",
    help: "Total envelope ingest requests handled by outcome status",
    labelNames: ["status"] as const,
    registers: [register],
  });

  const ingestIgnoredItemsTotal = new Counter({
    name: "errors_ingest_ignored_items_total",
    help: "Total ignored non-event envelope items by project slug and normalized item type",
    labelNames: ["project", "item_type"] as const,
    registers: [register],
  });

  // Prometheus cannot see an increase in a series that starts above zero, so
  // the outcomes that lose events exist before the first one happens.
  for (const status of LOST_EVENT_STATUSES)
    ingestEventsTotal.inc({ status }, 0);

  const issueChangesTotal = new Counter({
    name: "errors_issue_changes_total",
    help: "Issues that an event opened (new) or reopened (regressed) by project slug",
    labelNames: ["project", "change"] as const,
    registers: [register],
  });

  const metricsSnapshotRefreshErrorsTotal = new Counter({
    name: "errors_metrics_snapshot_refresh_errors_total",
    help: "Total errors encountered while refreshing database-backed metrics snapshots",
    registers: [register],
  });

  const metricsSnapshotStale = new Gauge({
    name: "errors_metrics_snapshot_stale",
    help: "Whether the most recent database-backed metrics snapshot refresh failed (1 = stale, 0 = fresh)",
    registers: [register],
  });

  const outboxPending = new Gauge({
    name: "errors_outbox_pending",
    help: "Number of unsent notification outbox messages",
    registers: [register],
  });
  const canonicalProjectConflicts = new Gauge({
    name: "errors_canonical_project_conflicts",
    help: "Canonical project IDs quarantined because their stored identity conflicts",
    registers: [register],
  });

  outboxPending.set(0);
  canonicalProjectConflicts.set(0);
  metricsSnapshotStale.set(0);

  return {
    register,
    bugsinkIssuesUnresolved,
    bugsinkProjectDigestedEvents,
    ingestEventsTotal,
    ingestIgnoredItemsTotal,
    issueChangesTotal,
    metricsSnapshotRefreshErrorsTotal,
    metricsSnapshotStale,
    outboxPending,
    canonicalProjectConflicts,
    refreshFromSnapshot: (snapshot) => {
      bugsinkIssuesUnresolved.reset();
      bugsinkProjectDigestedEvents.reset();
      for (const project of snapshot.projects) {
        bugsinkIssuesUnresolved.set(
          { project: project.slug },
          project.unresolvedCount,
        );
        bugsinkProjectDigestedEvents.set(
          { project: project.slug },
          project.digestedEventCount,
        );
        issueChangesTotal.inc({ project: project.slug, change: "new" }, 0);
        issueChangesTotal.inc(
          { project: project.slug, change: "regressed" },
          0,
        );
      }
      outboxPending.set(snapshot.pendingOutboxCount);
      metricsSnapshotStale.set(0);
    },
  };
}

let sdk: NodeSDK | undefined;
let tracingActive = false;

export function initializeTelemetry(
  config: Pick<Bootstrap, "OTEL_EXPORTER_OTLP_ENDPOINT">,
  telemetryEnabled: boolean,
): void {
  tracingActive = false;
  if (!telemetryEnabled || config.OTEL_EXPORTER_OTLP_ENDPOINT === undefined) {
    return;
  }

  sdk = new NodeSDK({
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: SERVICE_NAME }),
    spanProcessors: [
      new BatchSpanProcessor({
        exporter: new OTLPTraceExporter({
          url: `${config.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/$/u, "")}/v1/traces`,
        }),
      }),
    ],
    contextManager: new AsyncLocalStorageContextManager(),
  });
  sdk.start();
  tracingActive = true;
}

export async function traceRequest<T>(
  request: Request,
  route: string,
  operation: () => Promise<T>,
): Promise<T> {
  if (!tracingActive) {
    return operation();
  }
  const inboundContext = propagation.extract(
    context.active(),
    Object.fromEntries(request.headers),
  );
  return context.with(inboundContext, () =>
    errorsTracer.startActiveSpan(
      route,
      {
        kind: SpanKind.SERVER,
        attributes: {
          "http.request.method": request.method,
          "http.route": route,
        },
      },
      async (span) => {
        try {
          return await operation();
        } catch (error) {
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw error;
        } finally {
          span.end();
        }
      },
    ),
  );
}

export async function shutdownTelemetry(): Promise<void> {
  if (sdk !== undefined) {
    await sdk.shutdown();
  }
  sdk = undefined;
  tracingActive = false;
}
