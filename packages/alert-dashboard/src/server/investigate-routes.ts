import { Temporal } from "@js-temporal/polyfill";
import type { TempoClient } from "@shepherdjerred/ops-clients/tempo.ts";
import { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import type { Context, Hono } from "hono";
import { z } from "zod";

import type { SeriesPort } from "#application/ports";
import {
  grafanaExploreLogsUrl,
  grafanaExploreMetricsUrl,
  grafanaExploreTracesUrl,
  type GrafanaDatasourceUids,
} from "#domain/ops-links";
import { toContractDate } from "#shared/time";
import {
  MAX_LOG_LINES,
  MAX_TRACES,
  buildDefaultLogQl,
  buildGeneralTraceQl,
  buildPresetPromQl,
  metricSeriesName,
  normalizeLokiStreamsPayload,
  normalizeOtlpTraceToWaterfall,
  resolveBoundedRange,
  resolveNamespaces,
} from "./investigate-helpers.ts";

const DEFAULT_CONCURRENCY = 6;

export type InvestigateOperatorVerifier = (
  request: Request,
) => Promise<
  | { readonly login: string; readonly displayName?: string | null }
  | { readonly status: 401 | 403 | 503; readonly error: string }
>;

export type LokiProxyPort = {
  readonly queryLokiRange: (input: {
    readonly query: string;
    readonly fromMs: number;
    readonly toMs: number;
    readonly limit: number;
    readonly direction?: "backward" | "forward";
    readonly signal?: AbortSignal;
  }) => Promise<unknown>;
};

export type InvestigateTempoPort = Pick<TempoClient, "search" | "getTrace">;

export type InvestigateRoutesOptions = {
  readonly series?: SeriesPort | undefined;
  readonly loki?: LokiProxyPort | undefined;
  readonly tempo?: InvestigateTempoPort | null | undefined;
  readonly grafanaUids?: GrafanaDatasourceUids | undefined;
  readonly services?: ServiceIndex | undefined;
  readonly verifyOperator?: InvestigateOperatorVerifier | undefined;
  readonly maxConcurrency?: number | undefined;
  readonly nowMs?: (() => number) | undefined;
};

const MetricsQuerySchema = z.object({
  query: z.string().trim().min(1).max(2000).optional(),
  preset: z.enum(["cpu", "memory", "restarts", "errors"]).optional(),
  service: z.string().trim().max(120).optional(),
  namespace: z.string().trim().max(120).optional(),
  fromMs: z.coerce.number().optional(),
  toMs: z.coerce.number().optional(),
});

const LogsQuerySchema = z.object({
  query: z.string().trim().min(1).max(2000).optional(),
  service: z.string().trim().max(120).optional(),
  namespace: z.string().trim().max(120).optional(),
  search: z.string().trim().max(400).optional(),
  fromMs: z.coerce.number().optional(),
  toMs: z.coerce.number().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LOG_LINES).default(200),
  direction: z.enum(["backward", "forward"]).default("backward"),
});

const TracesQuerySchema = z.object({
  query: z.string().trim().min(1).max(2000).optional(),
  service: z.string().trim().max(120).optional(),
  status: z.enum(["all", "ok", "error"]).default("all"),
  minDurationMs: z.coerce.number().min(0).max(600_000).optional(),
  fromMs: z.coerce.number().optional(),
  toMs: z.coerce.number().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_TRACES).default(40),
});

const TraceIdParamSchema = z
  .string()
  .regex(/^(?:[0-9a-f]{16}|[0-9a-f]{32})$/iu, "Invalid trace ID");

class QuerySemaphore {
  readonly #max: number;
  #active = 0;
  readonly #waiters: (() => void)[] = [];

  constructor(max: number) {
    this.#max = max;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.#active >= this.#max) {
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
      });
    }
    this.#active += 1;
    try {
      return await fn();
    } finally {
      this.#active -= 1;
      const next = this.#waiters.shift();
      if (next !== undefined) next();
    }
  }
}

async function authorizeInvestigate(
  context: Context,
  verifyOperator: InvestigateOperatorVerifier | undefined,
): Promise<Response | null> {
  if (verifyOperator === undefined) {
    return context.json({ error: "Investigation is not configured" }, 503);
  }
  const result = await verifyOperator(context.req.raw);
  if ("error" in result) {
    return context.json({ error: result.error }, result.status);
  }
  return null;
}

async function prepareScopedQuery<
  T extends {
    readonly fromMs?: number | undefined;
    readonly toMs?: number | undefined;
    readonly service?: string | undefined;
    readonly namespace?: string | undefined;
  },
>(params: {
  readonly context: Context;
  readonly verifyOperator: InvestigateOperatorVerifier | undefined;
  readonly configured: boolean;
  readonly unavailableMessage: string;
  readonly schema: z.ZodType<T>;
  readonly services: ServiceIndex;
  readonly nowMs: () => number;
}): Promise<
  | { readonly response: Response }
  | {
      readonly parsed: T;
      readonly range: { readonly fromMs: number; readonly toMs: number };
      readonly namespaces: readonly string[];
    }
> {
  const denied = await authorizeInvestigate(
    params.context,
    params.verifyOperator,
  );
  if (denied !== null) return { response: denied };
  if (!params.configured) {
    return {
      response: params.context.json({ error: params.unavailableMessage }, 503),
    };
  }
  const parsed = params.schema.parse(params.context.req.query());
  const range = resolveBoundedRange(parsed.fromMs, parsed.toMs, params.nowMs());
  if ("error" in range) {
    return { response: params.context.json({ error: range.error }, 400) };
  }
  const namespaces = resolveNamespaces(
    params.services,
    parsed.service,
    parsed.namespace,
  );
  return { parsed, range, namespaces };
}

/**
 * Registers operator-verified, semaphore-guarded interactive observability
 * routes under `/api/v1/investigate/*` for PromQL, LogQL (via Grafana proxy),
 * and general TraceQL (via Tempo).
 */
export function registerInvestigateRoutes(
  app: Hono,
  options: InvestigateRoutesOptions,
): void {
  const semaphore = new QuerySemaphore(
    options.maxConcurrency ?? DEFAULT_CONCURRENCY,
  );
  const services = options.services ?? new ServiceIndex();
  const uids: GrafanaDatasourceUids = options.grafanaUids ?? {
    prometheus: "prometheus",
    loki: "loki",
    tempo: "tempo",
  };
  const nowMs =
    options.nowMs ?? (() => Temporal.Now.instant().epochMilliseconds);

  app.get("/api/v1/investigate/metrics", async (context) => {
    const prepared = await prepareScopedQuery({
      context,
      verifyOperator: options.verifyOperator,
      configured: options.series !== undefined,
      unavailableMessage: "Prometheus is not configured",
      schema: MetricsQuerySchema,
      services,
      nowMs,
    });
    if ("response" in prepared) return prepared.response;
    const seriesPort = options.series;
    if (seriesPort === undefined) {
      return context.json({ error: "Prometheus is not configured" }, 503);
    }

    const { parsed, range, namespaces } = prepared;
    const expr =
      parsed.query ?? buildPresetPromQl(parsed.preset ?? "cpu", namespaces);
    const spanSeconds = Math.max(
      1,
      Math.ceil((range.toMs - range.fromMs) / 1000),
    );
    const stepSeconds = Math.max(15, Math.ceil(spanSeconds / 240));

    const raw = await semaphore.run(() =>
      seriesPort.range(
        {
          promql: expr,
          startSeconds: Math.floor(range.fromMs / 1000),
          endSeconds: Math.ceil(range.toMs / 1000),
          stepSeconds,
        },
        context.req.raw.signal,
      ),
    );

    const series = raw.map((entry, idx) => ({
      name: metricSeriesName(entry.metric, idx),
      points: entry.points,
    }));

    return context.json({
      query: expr,
      fromMs: range.fromMs,
      toMs: range.toMs,
      stepSeconds,
      series,
      grafanaExploreUrl: grafanaExploreMetricsUrl({
        expr,
        prometheusUid: uids.prometheus,
        range,
      }),
    });
  });

  app.get("/api/v1/investigate/logs", async (context) => {
    const prepared = await prepareScopedQuery({
      context,
      verifyOperator: options.verifyOperator,
      configured: options.loki !== undefined,
      unavailableMessage: "Loki proxy is not configured",
      schema: LogsQuerySchema,
      services,
      nowMs,
    });
    if ("response" in prepared) return prepared.response;
    const lokiPort = options.loki;
    if (lokiPort === undefined) {
      return context.json({ error: "Loki proxy is not configured" }, 503);
    }

    const { parsed, range, namespaces } = prepared;
    const baseExpr = parsed.query ?? buildDefaultLogQl(namespaces, undefined);
    const expr =
      parsed.search === undefined || parsed.search === ""
        ? baseExpr
        : `${baseExpr} |= ${JSON.stringify(parsed.search)}`;

    const raw = await semaphore.run(() =>
      lokiPort.queryLokiRange({
        query: expr,
        fromMs: range.fromMs,
        toMs: range.toMs,
        limit: parsed.limit,
        direction: parsed.direction,
        signal: context.req.raw.signal,
      }),
    );

    const entries = normalizeLokiStreamsPayload(raw);
    return context.json({
      query: expr,
      fromMs: range.fromMs,
      toMs: range.toMs,
      entries,
      grafanaExploreUrl: grafanaExploreLogsUrl({
        expr,
        lokiUid: uids.loki,
        range,
      }),
    });
  });

  app.get("/api/v1/investigate/traces", async (context) => {
    const denied = await authorizeInvestigate(context, options.verifyOperator);
    if (denied !== null) return denied;
    if (options.tempo === undefined || options.tempo === null) {
      return context.json({ error: "Tempo is not configured" }, 503);
    }

    const parsed = TracesQuerySchema.parse(context.req.query());
    const range = resolveBoundedRange(parsed.fromMs, parsed.toMs, nowMs());
    if ("error" in range) {
      return context.json({ error: range.error }, 400);
    }

    const traceQl = buildGeneralTraceQl({
      query: parsed.query,
      service: parsed.service,
      status: parsed.status,
      minDurationMs: parsed.minDurationMs,
    });
    const tempo = options.tempo;

    const result = await semaphore.run(() =>
      tempo.search({
        query: traceQl,
        start: toContractDate(
          Temporal.Instant.fromEpochMilliseconds(range.fromMs),
        ),
        end: toContractDate(Temporal.Instant.fromEpochMilliseconds(range.toMs)),
        limit: parsed.limit,
      }),
    );

    return context.json({
      query: traceQl,
      fromMs: range.fromMs,
      toMs: range.toMs,
      truncated: result.truncated,
      traces: result.traces.map((trace) => ({
        traceId: trace.traceId,
        rootServiceName: trace.rootServiceName ?? "unknown",
        rootTraceName: trace.rootTraceName ?? trace.traceId.slice(0, 12),
        startedAtMs: trace.startedAt.getTime(),
        durationMs: trace.durationMs,
        spanCount: trace.spanCount ?? null,
        errorCount: trace.errorCount ?? 0,
      })),
      grafanaExploreUrl: grafanaExploreTracesUrl({
        query: traceQl,
        tempoUid: uids.tempo,
        range,
      }),
    });
  });

  app.get("/api/v1/investigate/traces/:traceId", async (context) => {
    const denied = await authorizeInvestigate(context, options.verifyOperator);
    if (denied !== null) return denied;
    if (options.tempo === undefined || options.tempo === null) {
      return context.json({ error: "Tempo is not configured" }, 503);
    }

    const traceId = TraceIdParamSchema.parse(context.req.param("traceId"));
    const tempo = options.tempo;
    const rawTrace = await semaphore.run(() => tempo.getTrace(traceId));
    if (rawTrace === null) {
      return context.json({ error: "Trace not found" }, 404);
    }
    const waterfall = normalizeOtlpTraceToWaterfall(rawTrace);
    return context.json({
      ...waterfall,
      grafanaExploreUrl: grafanaExploreTracesUrl({
        query: traceId,
        tempoUid: uids.tempo,
      }),
    });
  });
}
