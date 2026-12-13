import { Hono, type Context } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { isBotUserAgent } from "#domain/bot-filter.ts";
import {
  normalizeNativeEvent,
  normalizePostHogEvent,
  resolveNativeEventSource,
  type NormalizationResult,
  type NormalizedEvent,
  type PersonAction,
} from "#domain/normalize.ts";
import {
  createIngestRateLimiter,
  type IngestRateLimiter,
} from "#domain/rate-limit.ts";
import type { ResolvedSitesCatalog } from "#domain/sites-config.ts";
import {
  createAnalyticsMetrics,
  type AnalyticsMetrics,
} from "#infrastructure/metrics.ts";
import type { AnalyticsRepository } from "#infrastructure/repository.ts";
import {
  NativeCaptureRequestSchema,
  PostHogBatchRequestSchema,
  PostHogCaptureRequestSchema,
  type NativeCaptureEvent,
  type PostHogWireEvent,
} from "#shared/ingest-contract.ts";
import {
  applyOriginValidatedCors,
  decodeJsonRequest,
  extractClientIp,
  resolveTrackerBundle,
} from "./ingest-http-helpers.ts";

export type IngestAppDeps = {
  readonly reportError?: ((error: unknown) => void) | undefined;
  readonly repo: AnalyticsRepository;
  readonly catalog: ResolvedSitesCatalog;
  readonly ingestEnabled?: (() => Promise<boolean>) | undefined;
  readonly rateLimiter?: IngestRateLimiter | undefined;
  readonly metrics?: AnalyticsMetrics | undefined;
  readonly trackerScript?: string | undefined;
  readonly trackerBundlePath?: string | undefined;
  readonly now?: (() => Date) | undefined;
};

type IngestRuntime = {
  readonly repo: AnalyticsRepository;
  readonly catalog: ResolvedSitesCatalog;
  readonly ingestEnabled: () => Promise<boolean>;
  readonly rateLimiter: IngestRateLimiter;
  readonly metrics: AnalyticsMetrics;
  readonly now: () => Date;
};

function checkRateLimit(
  c: Context,
  runtime: IngestRuntime,
  count: number,
  sourceLabel: string,
): Response | null {
  const decision = runtime.rateLimiter.consume({
    ip: extractClientIp(c),
    eventCount: count,
  });
  if (decision.allowed) return null;
  runtime.metrics.ingestEventsTotal.inc(
    { status: "rate_limited", source: sourceLabel },
    count,
  );
  c.header("Retry-After", String(decision.retryAfterSeconds));
  return c.json({ error: decision.reason }, 429);
}

type BatchNormalizeContext = {
  readonly userAgent: string | undefined;
  readonly bot: boolean;
  readonly geoHeaders: {
    readonly cfIpCountry: string | undefined;
    readonly cfIpCity: string | undefined;
  };
  readonly allowedHosts: ReadonlySet<string> | undefined;
  readonly hostToSiteKey: ReadonlyMap<string, string>;
  readonly now: Date;
};

type BatchNormalizeResult = {
  readonly accepted: NormalizedEvent[];
  readonly actions: PersonAction[];
  readonly dropped: number;
};

function createBatchNormalizeContext(
  c: Context,
  runtime: IngestRuntime,
): BatchNormalizeContext {
  const userAgent = c.req.header("User-Agent");
  return {
    userAgent,
    bot: isBotUserAgent(userAgent),
    geoHeaders: {
      cfIpCountry: c.req.header("CF-IPCountry"),
      cfIpCity: c.req.header("CF-IPCity"),
    },
    allowedHosts:
      runtime.catalog.allowedHosts.size > 0
        ? runtime.catalog.allowedHosts
        : undefined,
    hostToSiteKey: runtime.catalog.hostToSiteKey,
    now: runtime.now(),
  };
}

function normalizeEventBatch<TRaw>(options: {
  readonly events: readonly TRaw[];
  readonly c: Context;
  readonly runtime: IngestRuntime;
  readonly resolveSource: (ev: TRaw) => string;
  readonly normalize: (
    ev: TRaw,
    ctx: BatchNormalizeContext,
  ) => NormalizationResult;
}): BatchNormalizeResult {
  const { events, c, runtime, resolveSource, normalize } = options;
  const ctx = createBatchNormalizeContext(c, runtime);
  const accepted: NormalizedEvent[] = [];
  const actions: PersonAction[] = [];
  let dropped = 0;

  for (const rawEv of events) {
    const source = resolveSource(rawEv);
    if (source === "web" && ctx.bot) {
      dropped += 1;
      runtime.metrics.ingestEventsTotal.inc({ status: "bot", source: "web" });
      continue;
    }

    const norm = normalize(rawEv, ctx);
    if (norm.status === "dropped") {
      dropped += 1;
      runtime.metrics.ingestEventsTotal.inc({ status: "dropped", source });
      continue;
    }
    accepted.push(norm.event);
    if (norm.personAction !== null) actions.push(norm.personAction);
  }
  return { accepted, actions, dropped };
}

function normalizeNativeBatch(options: {
  readonly rawEvents: readonly NativeCaptureEvent[];
  readonly batchSiteKey: string | undefined;
  readonly c: Context;
  readonly runtime: IngestRuntime;
}): BatchNormalizeResult {
  return normalizeEventBatch({
    events: options.rawEvents,
    c: options.c,
    runtime: options.runtime,
    resolveSource: (rawEv) => resolveNativeEventSource(rawEv, "web"),
    normalize: (rawEv, ctx) =>
      normalizeNativeEvent(rawEv, {
        defaultSiteKey: options.batchSiteKey,
        defaultSource: "web",
        allowedHosts: ctx.allowedHosts,
        hostToSiteKey: ctx.hostToSiteKey,
        userAgent: ctx.userAgent,
        geoHeaders: ctx.geoHeaders,
        now: ctx.now,
      }),
  });
}

function normalizePostHogBatch(options: {
  readonly wireEvents: readonly PostHogWireEvent[];
  readonly c: Context;
  readonly runtime: IngestRuntime;
}): BatchNormalizeResult {
  return normalizeEventBatch({
    events: options.wireEvents,
    c: options.c,
    runtime: options.runtime,
    resolveSource: (rawEv) => {
      const propSource = rawEv.properties?.["source"];
      return typeof propSource === "string" ? propSource : "backend";
    },
    normalize: (rawEv, ctx) =>
      normalizePostHogEvent(rawEv, {
        defaultSource: "backend",
        allowedHosts: ctx.allowedHosts,
        hostToSiteKey: ctx.hostToSiteKey,
        userAgent: ctx.userAgent,
        geoHeaders: ctx.geoHeaders,
        now: ctx.now,
      }),
  });
}

async function handleNativeCapture(
  c: Context,
  runtime: IngestRuntime,
): Promise<Response> {
  const cors = applyOriginValidatedCors(c, runtime.catalog.allowedOrigins);
  if (cors.hasOrigin && !cors.originAllowed) {
    runtime.metrics.ingestEventsTotal.inc({
      status: "rejected",
      source: "web",
    });
    return c.json({ error: "origin_not_allowed" }, 403);
  }
  if (!(await runtime.ingestEnabled())) {
    runtime.metrics.ingestEventsTotal.inc({
      status: "rejected",
      source: "web",
    });
    return c.json({ error: "ingest_disabled" }, 503);
  }

  const contentType = (c.req.header("Content-Type") ?? "").toLowerCase();
  const isJsonOrBeacon =
    contentType === "" ||
    contentType.includes("application/json") ||
    contentType.includes("text/plain");
  if (!isJsonOrBeacon) return c.json({ error: "unsupported_media_type" }, 415);

  const decoded = await decodeJsonRequest(c, runtime.metrics, "web");
  if (!decoded.ok) return decoded.response;

  const parsed = NativeCaptureRequestSchema.safeParse(decoded.value);
  if (!parsed.success) {
    runtime.metrics.ingestEventsTotal.inc({
      status: "rejected",
      source: "web",
    });
    return c.json(
      {
        error: "invalid_payload",
        issues: parsed.error.issues.map((i) => i.message),
      },
      400,
    );
  }

  const rawEvents =
    "events" in parsed.data
      ? parsed.data.events
      : "batch" in parsed.data
        ? parsed.data.batch
        : [parsed.data];
  const batchSiteKey = parsed.data.siteKey ?? parsed.data.site_key;
  runtime.metrics.ingestBatchSize.observe(rawEvents.length);

  const limited = checkRateLimit(c, runtime, rawEvents.length, "web");
  if (limited !== null) return limited;

  const { accepted, actions, dropped } = normalizeNativeBatch({
    rawEvents,
    batchSiteKey,
    c,
    runtime,
  });

  const result = await runtime.repo.ingestEvents(accepted, actions);
  if (result.inserted > 0) {
    runtime.metrics.ingestEventsTotal.inc(
      { status: "accepted", source: "web" },
      result.inserted,
    );
  }
  if (result.duplicates > 0) {
    runtime.metrics.ingestEventsTotal.inc(
      { status: "duplicate", source: "web" },
      result.duplicates,
    );
  }

  return c.json(
    {
      status: "ok",
      accepted: result.inserted,
      duplicates: result.duplicates,
      dropped,
    },
    202,
  );
}

async function handlePostHogIngest(
  c: Context,
  runtime: IngestRuntime,
  mode: "batch" | "capture",
): Promise<Response> {
  const cors = applyOriginValidatedCors(c, runtime.catalog.allowedOrigins);
  if (cors.hasOrigin && !cors.originAllowed) {
    return c.json({ error: "origin_not_allowed" }, 403);
  }
  if (!(await runtime.ingestEnabled())) {
    return c.json({ error: "ingest_disabled" }, 503);
  }

  const decoded = await decodeJsonRequest(c, runtime.metrics, "backend");
  if (!decoded.ok) return decoded.response;

  let wireEvents: readonly PostHogWireEvent[];
  if (mode === "batch") {
    const parsed = PostHogBatchRequestSchema.safeParse(decoded.value);
    if (!parsed.success) return c.json({ error: "invalid_batch_payload" }, 400);
    wireEvents = parsed.data.batch;
  } else {
    const parsed = PostHogCaptureRequestSchema.safeParse(decoded.value);
    if (!parsed.success) {
      return c.json({ error: "invalid_capture_payload" }, 400);
    }
    wireEvents = [parsed.data];
  }

  runtime.metrics.ingestBatchSize.observe(wireEvents.length);
  const limited = checkRateLimit(c, runtime, wireEvents.length, "backend");
  if (limited !== null) return limited;

  const { accepted, actions, dropped } = normalizePostHogBatch({
    wireEvents,
    c,
    runtime,
  });
  const result = await runtime.repo.ingestEvents(accepted, actions);
  if (result.inserted > 0) {
    runtime.metrics.ingestEventsTotal.inc(
      { status: "accepted", source: "backend" },
      result.inserted,
    );
  }
  if (result.duplicates > 0) {
    runtime.metrics.ingestEventsTotal.inc(
      { status: "duplicate", source: "backend" },
      result.duplicates,
    );
  }

  return c.json(
    {
      status: 1,
      accepted: result.inserted,
      duplicates: result.duplicates,
      dropped,
    },
    200,
  );
}

export function createIngestApp(deps: IngestAppDeps): Hono {
  const app = new Hono();
  const runtime: IngestRuntime = {
    repo: deps.repo,
    catalog: deps.catalog,
    ingestEnabled: deps.ingestEnabled ?? (() => Promise.resolve(true)),
    rateLimiter: deps.rateLimiter ?? createIngestRateLimiter(),
    metrics: deps.metrics ?? createAnalyticsMetrics(),
    now: deps.now ?? (() => new Date()),
  };

  app.use(secureHeaders({ crossOriginResourcePolicy: false }));
  app.get("/healthz", (c) => c.text("ok", 200));

  app.get("/t.js", async (c) => {
    const { body, etag } = await resolveTrackerBundle(deps);
    const headers = {
      ETag: etag,
      "Cache-Control": "public, max-age=3600",
      "Cross-Origin-Resource-Policy": "cross-origin",
    };
    return c.req.header("If-None-Match") === etag
      ? c.body(null, 304, headers)
      : c.body(body, 200, {
          ...headers,
          "Content-Type": "application/javascript; charset=utf-8",
        });
  });

  const handleOptions = (c: Context): Response => {
    const cors = applyOriginValidatedCors(c, runtime.catalog.allowedOrigins);
    return cors.hasOrigin && !cors.originAllowed
      ? c.json({ error: "origin_not_allowed" }, 403)
      : c.body(null, 204);
  };

  app.options("/v1/capture", handleOptions);
  app.post("/v1/capture", (c) => handleNativeCapture(c, runtime));

  app.options("/batch", handleOptions);
  app.options("/batch/", handleOptions);
  app.options("/capture", handleOptions);
  app.options("/capture/", handleOptions);
  app.post("/batch", (c) => handlePostHogIngest(c, runtime, "batch"));
  app.post("/batch/", (c) => handlePostHogIngest(c, runtime, "batch"));
  app.post("/capture", (c) => handlePostHogIngest(c, runtime, "capture"));
  app.post("/capture/", (c) => handlePostHogIngest(c, runtime, "capture"));

  app.all("*", (c) => c.json({ error: "not_found" }, 404));
  app.onError((error, c) => {
    deps.reportError?.(error);
    console.error(
      JSON.stringify({
        level: "error",
        message: "analytics_ingest_request_failed",
        path: c.req.path,
        error: error.message,
      }),
    );
    return c.json({ error: "internal_server_error" }, 500);
  });

  return app;
}
