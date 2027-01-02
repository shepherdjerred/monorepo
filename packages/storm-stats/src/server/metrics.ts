import type { Hono } from "hono";
import {
  Counter,
  Gauge,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from "prom-client";
import {
  createFlagMetricSet,
  createFlagMetricsRecorder,
} from "@shepherdjerred/feature-flags/observability.ts";
import { MAP_PICTURES_API_PATH } from "@shepherdjerred/storm-stats/shared/map-pictures.ts";
import { SNAPSHOT_SECTIONS } from "./ingest/sections.ts";
import { nextReadRoute } from "./next/reads.ts";
import {
  PROTECTION_DENIALS_API_PATH,
  SEASONAL_API_PATH,
  STAFF_UNEXPECTED_WORLD_CHANGES_API_PATH,
  WORLD_CHANGES_API_PATH,
} from "@shepherdjerred/storm-stats/shared/routes.ts";

export type ListenerLabel = "public" | "staff" | "ingest";
export type IngestBatchOutcome =
  | "accepted"
  | "unauthorized"
  | "disabled"
  | "invalid"
  | "too_large";

const KNOWN_EXACT_ROUTES = new Set([
  "/healthz",
  "/readyz",
  "/metrics",
  "/api/v1/viewer",
  "/api/v1/overview",
  "/api/v1/trends",
  "/api/v1/players",
  "/api/v1/pvp",
  "/api/v1/gameplay",
  "/api/v1/progression",
  SEASONAL_API_PATH,
  "/api/v1/economy",
  "/api/v1/minigames",
  "/api/v1/server-health",
  "/api/v1/server-health/sample",
  WORLD_CHANGES_API_PATH,
  PROTECTION_DENIALS_API_PATH,
  MAP_PICTURES_API_PATH,
  "/api/v1/ingest",
  "/api/v1/staff-records/retention",
  "/api/v1/livemap-presence",
  "/api/v1/livemap/locate-me",
  "/api/staff/network",
  "/api/staff/connection-reports/recent",
  "/api/staff/connection-reports/lookup",
  "/api/staff/bounces",
  "/api/staff/query",
  STAFF_UNEXPECTED_WORLD_CHANGES_API_PATH,
]);

export function classifyMetricRoute(pathname: string): string {
  if (KNOWN_EXACT_ROUTES.has(pathname)) {
    return pathname;
  }
  if (/^\/api\/v1\/players\/[^/]+$/u.test(pathname)) {
    return "/api/v1/players/:id";
  }
  if (/^\/api\/v1\/players\/[^/]+\/history$/u.test(pathname)) {
    return "/api/v1/players/:id/history";
  }
  if (/^\/api\/v1\/heads\/[^/]+$/u.test(pathname)) {
    return "/api/v1/heads/:file";
  }
  if (pathname.startsWith(`${MAP_PICTURES_API_PATH}/`)) {
    return `${MAP_PICTURES_API_PATH}/:file`;
  }
  if (/^\/api\/v1\/minigames\/rwf\/matches\/[^/]+$/u.test(pathname)) {
    return "/api/v1/minigames/rwf/matches/:id";
  }
  if (/^\/api\/staff\/players\/[^/]+\/raw$/u.test(pathname)) {
    return "/api/staff/players/:id/raw";
  }
  if (/^\/api\/staff\/players\/[^/]+$/u.test(pathname)) {
    return "/api/staff/players/:id";
  }
  const nextRead = nextReadRoute(pathname);
  if (nextRead !== null) {
    return nextRead;
  }
  if (pathname.startsWith("/api/")) {
    return "/api/:unknown";
  }
  return pathname.startsWith("/assets/") ? "/assets/*" : "/:spa";
}

export function createStormStatsMetrics(options?: {
  readonly register?: Registry;
  readonly collectDefaults?: boolean;
}) {
  const register = options?.register ?? new Registry();
  register.setDefaultLabels({ service: "storm-stats" });
  if (options?.collectDefaults === true) {
    collectDefaultMetrics({ register, prefix: "storm_stats_" });
  }

  const httpRequestsTotal = new Counter({
    name: "storm_stats_http_requests_total",
    help: "HTTP requests handled by storm-stats across listeners",
    labelNames: ["listener", "method", "route", "status"] as const,
    registers: [register],
  });

  const httpRequestDurationSeconds = new Histogram({
    name: "storm_stats_http_request_duration_seconds",
    help: "HTTP request latency in seconds across storm-stats listeners",
    labelNames: ["listener", "method", "route"] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [register],
  });

  const ingestBatchesTotal = new Counter({
    name: "storm_stats_ingest_batches_total",
    help: "Ingest batch requests by bounded outcome",
    labelNames: ["result"] as const,
    registers: [register],
  });

  const ingestEventsTotal = new Counter({
    name: "storm_stats_ingest_events_total",
    help: "Ingested analytics events by idempotency outcome",
    labelNames: ["outcome"] as const,
    registers: [register],
  });

  const ingestRefusedSectionsTotal = new Counter({
    name: "storm_stats_ingest_refused_sections_total",
    help: "Invalid snapshot sections left out of stored ingest batches",
    labelNames: ["section"] as const,
    registers: [register],
  });
  // Start at 0, so the alert sees the first refusal as an increase.
  for (const section of SNAPSHOT_SECTIONS) {
    ingestRefusedSectionsTotal.inc({ section }, 0);
  }

  const playersTotal = new Gauge({
    name: "storm_stats_players_total",
    help: "Total unique players in storm-stats audience counts (shared analytics exclusion applied)",
    registers: [register],
  });

  const onlinePlayersGauge = new Gauge({
    name: "storm_stats_online_players",
    help: "Players online in the most recent server snapshot (shared analytics exclusion applied)",
    registers: [register],
  });

  const featureFlags = createFlagMetricsRecorder(
    createFlagMetricSet({
      counter: (definition) =>
        new Counter({ ...definition, registers: [register] }),
      gauge: (definition) =>
        new Gauge({ ...definition, registers: [register] }),
    }),
  );

  return {
    register,
    httpRequestsTotal,
    httpRequestDurationSeconds,
    ingestBatchesTotal,
    ingestEventsTotal,
    ingestRefusedSectionsTotal,
    playersTotal,
    onlinePlayersGauge,
    featureFlags,
  };
}

export type StormStatsMetrics = ReturnType<typeof createStormStatsMetrics>;

/** Counts and times every request to a listener. */
export function attachRequestMetrics(
  app: Hono,
  metrics: StormStatsMetrics,
  listener: ListenerLabel,
): void {
  app.use("*", async (c, next) => {
    const startedNs = Bun.nanoseconds();
    const route = classifyMetricRoute(c.req.path);
    await next();
    const elapsedSeconds = (Bun.nanoseconds() - startedNs) / 1_000_000_000;
    metrics.httpRequestDurationSeconds.observe(
      { listener, method: c.req.method, route },
      elapsedSeconds,
    );
    metrics.httpRequestsTotal.inc({
      listener,
      method: c.req.method,
      route,
      status: String(c.res.status),
    });
  });
}
