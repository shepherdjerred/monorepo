import type { Context, Hono } from "hono";
import type { ConsoleEnv } from "@shepherdjerred/console-server";
import { isBotUserAgent } from "#domain/bot-filter.ts";
import {
  createIngestRateLimiter,
  type IngestRateLimiter,
} from "#domain/rate-limit.ts";
import type { AnalyticsMetrics } from "#infrastructure/metrics.ts";
import type { AnalyticsRepository } from "#infrastructure/repository.ts";
import {
  CONSOLE_TELEMETRY_PATH,
  ConsoleTelemetryRequestSchema,
  MAX_CONSOLE_TELEMETRY_BODY_BYTES,
} from "#shared/console-telemetry.ts";
import {
  consoleForOrigin,
  toConsoleTelemetryRows,
} from "./console-telemetry-events.ts";
import { decodeJsonRequest, extractClientIp } from "./ingest-http-helpers.ts";

const SOURCE = "console";

type ConsoleTelemetryDeps = {
  readonly repo: AnalyticsRepository;
  readonly metrics: AnalyticsMetrics;
  readonly enabled: () => Promise<boolean>;
  readonly limiterFor?: ((consoleId: string) => IngestRateLimiter) | undefined;
};

/**
 * One limiter per console, so a looping console uses up neither another's
 * allowance nor the public one.
 */
export function createConsoleLimiters(
  dailyRowLimit = 20_000,
): (consoleId: string) => IngestRateLimiter {
  const limiters = new Map<string, IngestRateLimiter>();
  return (consoleId) => {
    const existing = limiters.get(consoleId);
    if (existing !== undefined) return existing;
    const limiter = createIngestRateLimiter({
      ipCapacity: 100,
      ipRefillPerSec: 2,
      globalCapacity: 500,
      globalRefillPerSec: 10,
      dailyRowLimit,
      now: () => Date.now(),
    });
    limiters.set(consoleId, limiter);
    return limiter;
  };
}

function allowOrigin(c: Context, origin: string): void {
  c.header("Vary", "Origin");
  c.header("Access-Control-Allow-Origin", origin);
  c.header("Access-Control-Allow-Methods", "POST, OPTIONS");
  c.header("Access-Control-Allow-Headers", "Content-Type");
  c.header("Access-Control-Max-Age", "86400");
}

function handlePreflight(c: Context): Response {
  const origin = c.req.header("Origin");
  if (origin === undefined || consoleForOrigin(origin) === undefined) {
    return c.json({ error: "origin_not_allowed" }, 403);
  }
  allowOrigin(c, origin);
  return c.body(null, 204);
}

async function handleTelemetry(
  c: Context,
  deps: ConsoleTelemetryDeps & {
    readonly limiterFor: (consoleId: string) => IngestRateLimiter;
  },
): Promise<Response> {
  const { metrics } = deps;
  const count = (status: string, events = 1): void => {
    if (events > 0) {
      metrics.ingestEventsTotal.inc({ status, source: SOURCE }, events);
    }
  };

  const origin = c.req.header("Origin");
  const console = consoleForOrigin(origin);
  if (origin === undefined || console === undefined) {
    count("rejected");
    return c.json({ error: "origin_not_allowed" }, 403);
  }
  allowOrigin(c, origin);

  // Off means off before the body is read, and without an error the console
  // would have to handle.
  if (!(await deps.enabled())) return c.body(null, 204);

  const userAgent = c.req.header("User-Agent");
  if (isBotUserAgent(userAgent)) {
    count("bot");
    return c.body(null, 204);
  }

  const contentType = (c.req.header("Content-Type") ?? "").toLowerCase();
  if (
    !contentType.startsWith("application/json") &&
    !contentType.startsWith("text/plain")
  ) {
    count("rejected");
    return c.json({ error: "unsupported_media_type" }, 415);
  }

  const decoded = await decodeJsonRequest(
    c,
    metrics,
    SOURCE,
    MAX_CONSOLE_TELEMETRY_BODY_BYTES,
  );
  if (!decoded.ok) return decoded.response;

  const parsed = ConsoleTelemetryRequestSchema.safeParse(decoded.value);
  if (!parsed.success) {
    count("rejected");
    // No details: the messages can repeat what was sent.
    return c.json({ error: "invalid_payload" }, 400);
  }

  const events = parsed.data.events.length;
  const decision = deps.limiterFor(console.id).consume({
    ip: extractClientIp(c),
    eventCount: events,
  });
  if (!decision.allowed) {
    count("rate_limited", events);
    c.header("Retry-After", String(decision.retryAfterSeconds));
    return c.json({ error: decision.reason }, 429);
  }

  const { rows, dropped, unknownNames } = toConsoleTelemetryRows(parsed.data, {
    console,
    userAgent,
    now: new Date(),
  });
  count("dropped", dropped.length);
  for (const reason of dropped) {
    metrics.consoleTelemetryIssuesTotal.inc({ console: console.id, reason });
  }
  for (const kind of unknownNames) {
    metrics.consoleTelemetryIssuesTotal.inc({
      console: console.id,
      reason: `unknown_${kind}`,
    });
  }
  if (rows.length === 0) return c.json({ error: "invalid_payload" }, 400);

  const inserted = await deps.repo.recordConsoleTelemetry(rows);
  count("accepted", inserted);
  count("duplicate", rows.length - inserted);
  return c.body(null, 204);
}

export function mountConsoleTelemetry(
  app: Hono<ConsoleEnv>,
  deps: ConsoleTelemetryDeps,
): void {
  const limiterFor = deps.limiterFor ?? createConsoleLimiters();
  app.options(CONSOLE_TELEMETRY_PATH, handlePreflight);
  app.post(CONSOLE_TELEMETRY_PATH, (c) =>
    handleTelemetry(c, { ...deps, limiterFor }),
  );
}
