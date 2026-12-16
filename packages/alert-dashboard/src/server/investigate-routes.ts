import { Temporal } from "@js-temporal/polyfill";
import type { TempoClient } from "@shepherdjerred/ops-clients/tempo.ts";
import { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import type { Context, Hono } from "hono";

import type { SeriesPort } from "#application/ports";
import {
  grafanaExploreLogsUrl,
  grafanaExploreMetricsUrl,
  grafanaExploreTracesUrl,
  type GrafanaDatasourceUids,
} from "#domain/ops-links";
import {
  InvestigateLogsInputSchema,
  InvestigateMetricsInputSchema,
  InvestigateTraceIdSchema,
  InvestigateTracesInputSchema,
  type InvestigateLogsInput,
  type InvestigateLogsResponse,
  type InvestigateMetricsInput,
  type InvestigateMetricsResponse,
  type InvestigateTraceDetailResponse,
  type InvestigateTracesInput,
  type InvestigateTracesResponse,
} from "#shared/investigate-schema";
import { toContractDate } from "#shared/time";
import {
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

export type InvestigateErrorStatus = 400 | 401 | 403 | 404 | 503;

export class InvestigateError extends Error {
  constructor(
    readonly status: InvestigateErrorStatus,
    message: string,
  ) {
    super(message);
    this.name = "InvestigateError";
  }
}

export type InvestigateHandlers = {
  readonly metrics: (
    input: InvestigateMetricsInput,
    request: Request,
    signal?: AbortSignal,
  ) => Promise<InvestigateMetricsResponse>;
  readonly logs: (
    input: InvestigateLogsInput,
    request: Request,
    signal?: AbortSignal,
  ) => Promise<InvestigateLogsResponse>;
  readonly traces: (
    input: InvestigateTracesInput,
    request: Request,
  ) => Promise<InvestigateTracesResponse>;
  readonly traceById: (
    traceId: string,
    request: Request,
  ) => Promise<InvestigateTraceDetailResponse>;
};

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

async function assertAuthorized(
  request: Request,
  verifyOperator: InvestigateOperatorVerifier | undefined,
): Promise<void> {
  if (verifyOperator === undefined) {
    throw new InvestigateError(503, "Investigation is not configured");
  }
  const result = await verifyOperator(request);
  if ("error" in result) {
    throw new InvestigateError(result.status, result.error);
  }
}

function handleInvestigateError(error: unknown, context: Context): Response {
  if (error instanceof InvestigateError) {
    return context.json({ error: error.message }, error.status);
  }
  throw error;
}

export function createInvestigateHandlers(
  options: InvestigateRoutesOptions,
): InvestigateHandlers {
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

  return {
    async metrics(input, request, signal) {
      await assertAuthorized(request, options.verifyOperator);
      const seriesPort = options.series;
      if (seriesPort === undefined) {
        throw new InvestigateError(503, "Prometheus is not configured");
      }
      const parsed = InvestigateMetricsInputSchema.parse(input);
      const range = resolveBoundedRange(parsed.fromMs, parsed.toMs, nowMs());
      if ("error" in range) {
        throw new InvestigateError(400, range.error);
      }
      const namespaces = resolveNamespaces(
        services,
        parsed.service,
        parsed.namespace,
      );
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
          signal,
        ),
      );

      const series = raw.map((entry, idx) => ({
        name: metricSeriesName(entry.metric, idx),
        points: entry.points.map(([ts, val]): [number, number | null] => [
          ts,
          val,
        ]),
      }));

      return {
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
      };
    },

    async logs(input, request, signal) {
      await assertAuthorized(request, options.verifyOperator);
      const lokiPort = options.loki;
      if (lokiPort === undefined) {
        throw new InvestigateError(503, "Loki proxy is not configured");
      }
      const parsed = InvestigateLogsInputSchema.parse(input);
      const range = resolveBoundedRange(parsed.fromMs, parsed.toMs, nowMs());
      if ("error" in range) {
        throw new InvestigateError(400, range.error);
      }
      const namespaces = resolveNamespaces(
        services,
        parsed.service,
        parsed.namespace,
      );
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
          ...(signal === undefined ? {} : { signal }),
        }),
      );

      const entries = normalizeLokiStreamsPayload(raw);
      return {
        query: expr,
        fromMs: range.fromMs,
        toMs: range.toMs,
        entries,
        grafanaExploreUrl: grafanaExploreLogsUrl({
          expr,
          lokiUid: uids.loki,
          range,
        }),
      };
    },

    async traces(input, request) {
      await assertAuthorized(request, options.verifyOperator);
      if (options.tempo === undefined || options.tempo === null) {
        throw new InvestigateError(503, "Tempo is not configured");
      }
      const parsed = InvestigateTracesInputSchema.parse(input);
      const range = resolveBoundedRange(parsed.fromMs, parsed.toMs, nowMs());
      if ("error" in range) {
        throw new InvestigateError(400, range.error);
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
          end: toContractDate(
            Temporal.Instant.fromEpochMilliseconds(range.toMs),
          ),
          limit: parsed.limit,
        }),
      );

      return {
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
      };
    },

    async traceById(rawTraceId, request) {
      await assertAuthorized(request, options.verifyOperator);
      if (options.tempo === undefined || options.tempo === null) {
        throw new InvestigateError(503, "Tempo is not configured");
      }
      const traceId = InvestigateTraceIdSchema.parse(rawTraceId);
      const tempo = options.tempo;
      const rawTrace = await semaphore.run(() => tempo.getTrace(traceId));
      if (rawTrace === null) {
        throw new InvestigateError(404, "Trace not found");
      }
      const waterfall = normalizeOtlpTraceToWaterfall(rawTrace);
      return {
        traceId: waterfall.traceId,
        totalDurationMs: waterfall.totalDurationMs,
        spans: waterfall.spans.map((span) => ({
          spanId: span.spanId,
          parentSpanId: span.parentSpanId,
          name: span.name,
          service: span.service,
          scopeName: span.scopeName,
          depth: span.depth,
          offsetMs: span.offsetMs,
          durationMs: span.durationMs,
          status: span.status,
          statusMessage: span.statusMessage,
          attributes: { ...span.attributes },
          resourceAttributes: { ...span.resourceAttributes },
          events: span.events.map((event) => ({
            name: event.name,
            timestampMs: event.timestampMs,
            attributes: { ...event.attributes },
          })),
        })),
        grafanaExploreUrl: grafanaExploreTracesUrl({
          query: traceId,
          tempoUid: uids.tempo,
        }),
      };
    },
  };
}

/**
 * Registers operator-verified, semaphore-guarded interactive observability
 * routes under `/api/v1/investigate/*` for PromQL, LogQL (via Grafana proxy),
 * and general TraceQL (via Tempo).
 */
export function registerInvestigateRoutes(
  app: Hono,
  options: InvestigateRoutesOptions,
  handlers: InvestigateHandlers = createInvestigateHandlers(options),
): void {
  app.get("/api/v1/investigate/metrics", async (context) => {
    try {
      return context.json(
        await handlers.metrics(
          context.req.query(),
          context.req.raw,
          context.req.raw.signal,
        ),
      );
    } catch (error) {
      return handleInvestigateError(error, context);
    }
  });

  app.get("/api/v1/investigate/logs", async (context) => {
    try {
      return context.json(
        await handlers.logs(
          context.req.query(),
          context.req.raw,
          context.req.raw.signal,
        ),
      );
    } catch (error) {
      return handleInvestigateError(error, context);
    }
  });

  app.get("/api/v1/investigate/traces", async (context) => {
    try {
      return context.json(
        await handlers.traces(context.req.query(), context.req.raw),
      );
    } catch (error) {
      return handleInvestigateError(error, context);
    }
  });

  app.get("/api/v1/investigate/traces/:traceId", async (context) => {
    try {
      return context.json(
        await handlers.traceById(context.req.param("traceId"), context.req.raw),
      );
    } catch (error) {
      return handleInvestigateError(error, context);
    }
  });
}
