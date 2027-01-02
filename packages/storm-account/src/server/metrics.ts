import type { LinkOutcome } from "./oauth/routes.ts";
import { Hono } from "hono";
import {
  Counter,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from "prom-client";

export type ListenerLabel = "public" | "internal";

const KNOWN_EXACT_ROUTES = new Set([
  "/",
  "/healthz",
  "/metrics",
  "/login",
  "/login/discord/callback",
  "/login/forum/callback",
  "/login/forum/ended",
  "/accounts/forum/remove",
  "/oauth/authorize",
  "/oauth/authorize/prove",
  "/oauth/submit-once.js",
  "/oauth/token",
  "/oauth/userinfo",
  "/oauth/forum-link",
  "/connect",
  "/connect/code",
  "/code",
  "/code/confirm",
  "/code/cancel",
  "/logout",
  "/settings",
  "/accounts",
  "/site.webmanifest",
  "/internal/v1/changes",
  "/internal/v1/codes",
  "/internal/v1/notices",
  "/api/trpc/session",
  "/api/trpc/settings",
  "/api/trpc/change",
  "/api/trpc/saveSettings",
  "/api/trpc/startDiscordSignIn",
  "/api/trpc/connections.list",
  "/api/trpc/connections.startLink",
  "/api/trpc/connections.startUnlink",
  "/api/trpc/connections.proveWithDiscord",
  "/api/trpc/connections.pending",
  "/api/trpc/connections.confirm",
  "/api/trpc/connections.cancel",
  "/api/trpc/connections.recent",
  "/api/trpc/connections.signOutEverywhere",
  "/api/trpc/forum.startSignIn",
  "/api/trpc/forum.startLink",
  "/api/trpc/forum.startUnlink",
  "/api/trpc/forum.prove",
  "/api/trpc/forum.startRemoval",
  "/api/trpc/forum.removal",
  "/api/trpc/forum.confirmRemoval",
  "/api/trpc/forum.cancelRemoval",
]);

export function classifyMetricRoute(pathname: string): string {
  if (KNOWN_EXACT_ROUTES.has(pathname)) {
    return pathname;
  }
  if (/^\/assets\/[^/]+$/u.test(pathname)) {
    return "/assets/:name";
  }
  if (pathname.startsWith("/storm/")) {
    return "/storm/:file";
  }
  if (/^\/internal\/v1\/players\/[^/]+\/settings$/u.test(pathname)) {
    return "/internal/v1/players/:uuid/settings";
  }
  if (/^\/internal\/v1\/changes\/[^/]+\/ack$/u.test(pathname)) {
    return "/internal/v1/changes/:id/ack";
  }
  if (/^\/internal\/v1\/notices\/[^/]+\/ack$/u.test(pathname)) {
    return "/internal/v1/notices/:id/ack";
  }
  if (pathname.startsWith("/api/trpc/")) {
    return "/api/trpc/:unknown";
  }
  if (pathname.startsWith("/api/")) {
    return "/api/:unknown";
  }
  if (pathname.startsWith("/internal/")) {
    return "/internal/:unknown";
  }
  return "/:unknown";
}

export function createStormAccountMetrics(options?: {
  readonly register?: Registry;
  readonly collectDefaults?: boolean;
}) {
  const register = options?.register ?? new Registry();
  register.setDefaultLabels({ service: "storm-account" });
  if (options?.collectDefaults !== false) {
    collectDefaultMetrics({ register, prefix: "storm_account_" });
  }

  const httpRequestsTotal = new Counter({
    name: "storm_account_http_requests_total",
    help: "HTTP requests handled by storm-account across listeners",
    labelNames: ["listener", "method", "route", "status"] as const,
    registers: [register],
  });

  const httpRequestDurationSeconds = new Histogram({
    name: "storm_account_http_request_duration_seconds",
    help: "HTTP request latency in seconds across storm-account listeners",
    labelNames: ["listener", "method", "route"] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [register],
  });

  const codesTotal = new Counter({
    name: "storm_account_codes_total",
    help: "One-time codes issued, and tries at typing one, by outcome",
    labelNames: ["outcome"] as const,
    registers: [register],
  });
  // Prometheus cannot see an increase from a series that did not exist yet.
  for (const outcome of ["issued", "right", "wrong", "limited"])
    codesTotal.inc({ outcome }, 0);

  const forumLinksTotal = new Counter({
    name: "storm_account_forum_links_total",
    help: "The forum's reports of a linked account, by outcome",
    labelNames: ["outcome"] as const,
    registers: [register],
  });
  const outcomes: LinkOutcome[] = [
    "linked",
    "already-linked",
    "unknown-subject",
    "other-forum-user",
    "other-account",
    "not-proven",
    "used",
    "invalid",
    "limited",
  ];
  for (const outcome of outcomes) forumLinksTotal.inc({ outcome }, 0);

  return {
    register,
    codesTotal,
    forumLinksTotal,
    httpRequestsTotal,
    httpRequestDurationSeconds,
  };
}

export type StormAccountMetrics = ReturnType<typeof createStormAccountMetrics>;

export function attachRequestMetrics(
  app: Hono,
  metrics: StormAccountMetrics,
  listener: ListenerLabel,
): void {
  app.use("*", async (c, next) => {
    const labels = {
      listener,
      method: c.req.method,
      route: classifyMetricRoute(c.req.path),
    };
    const endTimer = metrics.httpRequestDurationSeconds.startTimer(labels);
    try {
      await next();
    } finally {
      endTimer();
      metrics.httpRequestsTotal.inc({
        ...labels,
        status: String(c.res.status),
      });
    }
  });
}

export function metricsApp(metrics: StormAccountMetrics): Hono {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.get("/healthz", (c) => c.text("ok"));
  app.get("/metrics", async () => {
    return new Response(await metrics.register.metrics(), {
      status: 200,
      headers: {
        "Content-Type": metrics.register.contentType,
        "Cache-Control": "no-store",
      },
    });
  });
  return app;
}
