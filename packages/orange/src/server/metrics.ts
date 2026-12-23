import { Counter, Gauge, Histogram, Registry } from "prom-client";

export type HnMetrics = {
  readonly register: Registry;
  readonly httpRequestsTotal: Counter<
    "surface" | "route" | "method" | "status"
  >;
  readonly httpDurationSeconds: Histogram<"surface" | "route" | "method">;
  readonly upstreamRequestsTotal: Counter<"source" | "outcome">;
  readonly upstreamDurationSeconds: Histogram<"source" | "outcome">;
  readonly proxyActionsTotal: Counter<"action" | "outcome">;
  readonly proxyCircuitOpen: Gauge;
};

export function createHnMetrics(): HnMetrics {
  const register = new Registry();
  register.setDefaultLabels({ service: "orange" });

  const httpRequestsTotal = new Counter({
    name: "orange_http_requests_total",
    help: "Total HTTP requests served by hn",
    labelNames: ["surface", "route", "method", "status"] as const,
    registers: [register],
  });

  const httpDurationSeconds = new Histogram({
    name: "orange_http_request_duration_seconds",
    help: "Duration of HTTP requests served by hn in seconds",
    labelNames: ["surface", "route", "method"] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [register],
  });

  const upstreamRequestsTotal = new Counter({
    name: "orange_upstream_requests_total",
    help: "Total upstream requests sent to Firebase and Algolia",
    labelNames: ["source", "outcome"] as const,
    registers: [register],
  });

  const upstreamDurationSeconds = new Histogram({
    name: "orange_upstream_request_duration_seconds",
    help: "Duration of upstream requests sent to Firebase and Algolia in seconds",
    labelNames: ["source", "outcome"] as const,
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [register],
  });

  const proxyActionsTotal = new Counter({
    name: "hn_proxy_actions_total",
    help: "Total Hacker News write proxy actions by outcome",
    labelNames: ["action", "outcome"] as const,
    registers: [register],
  });

  const proxyCircuitOpen = new Gauge({
    name: "orange_proxy_circuit_open",
    help: "Whether the Hacker News write proxy circuit breaker is currently open (1 = open, 0 = closed)",
    registers: [register],
  });
  proxyCircuitOpen.set(0);

  return {
    register,
    httpRequestsTotal,
    httpDurationSeconds,
    upstreamRequestsTotal,
    upstreamDurationSeconds,
    proxyActionsTotal,
    proxyCircuitOpen,
  };
}
