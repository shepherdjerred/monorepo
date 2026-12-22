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
  cloneWaterfallSpans,
  metricSeriesName,
  normalizeLokiStreamsPayload,
  normalizeOtlpTraceToWaterfall,
  QuerySemaphore,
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

type InvestigateRuntime = {
  readonly options: InvestigateRoutesOptions;
  readonly semaphore: QuerySemaphore;
  readonly services: ServiceIndex;
  readonly uids: GrafanaDatasourceUids;
  readonly nowMs: () => number;
};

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

function requireBoundedRange(
  fromMs: number | undefined,
  toMs: number | undefined,
  nowMs: number,
): { readonly fromMs: number; readonly toMs: number } {
  const range = resolveBoundedRange(fromMs, toMs, nowMs);
  if ("error" in range) throw new InvestigateError(400, range.error);
  return range;
}

async function respondJson(
  context: Context,
  load: () => Promise<unknown>,
): Promise<Response> {
  try {
    return context.json(await load());
  } catch (error) {
    if (error instanceof InvestigateError) {
      return context.json({ error: error.message }, error.status);
    }
    throw error;
  }
}

async function runMetrics(
  runtime: InvestigateRuntime,
  input: InvestigateMetricsInput,
  request: Request,
  signal?: AbortSignal,
): Promise<InvestigateMetricsResponse> {
  await assertAuthorized(request, runtime.options.verifyOperator);
  const seriesPort = runtime.options.series;
  if (seriesPort === undefined) {
    throw new InvestigateError(503, "Prometheus is not configured");
  }
  const parsed = InvestigateMetricsInputSchema.parse(input);
  const range = requireBoundedRange(
    parsed.fromMs,
    parsed.toMs,
    runtime.nowMs(),
  );
  const namespaces = resolveNamespaces(
    runtime.services,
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
  const raw = await runtime.semaphore.run(() =>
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
  return {
    query: expr,
    fromMs: range.fromMs,
    toMs: range.toMs,
    stepSeconds,
    series: raw.map((entry, idx) => ({
      name: metricSeriesName(entry.metric, idx),
      points: entry.points.map(([ts, val]): [number, number | null] => [
        ts,
        val,
      ]),
    })),
    grafanaExploreUrl: grafanaExploreMetricsUrl({
      expr,
      prometheusUid: runtime.uids.prometheus,
      range,
    }),
  };
}

async function runLogs(
  runtime: InvestigateRuntime,
  input: InvestigateLogsInput,
  request: Request,
  signal?: AbortSignal,
): Promise<InvestigateLogsResponse> {
  await assertAuthorized(request, runtime.options.verifyOperator);
  const lokiPort = runtime.options.loki;
  if (lokiPort === undefined) {
    throw new InvestigateError(503, "Loki proxy is not configured");
  }
  const parsed = InvestigateLogsInputSchema.parse(input);
  const range = requireBoundedRange(
    parsed.fromMs,
    parsed.toMs,
    runtime.nowMs(),
  );
  const namespaces = resolveNamespaces(
    runtime.services,
    parsed.service,
    parsed.namespace,
  );
  const baseExpr = parsed.query ?? buildDefaultLogQl(namespaces, undefined);
  const expr =
    parsed.search === undefined || parsed.search === ""
      ? baseExpr
      : `${baseExpr} |= ${JSON.stringify(parsed.search)}`;
  const raw = await runtime.semaphore.run(() =>
    lokiPort.queryLokiRange({
      query: expr,
      fromMs: range.fromMs,
      toMs: range.toMs,
      limit: parsed.limit,
      direction: parsed.direction,
      ...(signal === undefined ? {} : { signal }),
    }),
  );
  return {
    query: expr,
    fromMs: range.fromMs,
    toMs: range.toMs,
    entries: normalizeLokiStreamsPayload(raw),
    grafanaExploreUrl: grafanaExploreLogsUrl({
      expr,
      lokiUid: runtime.uids.loki,
      range,
    }),
  };
}

function requireTempo(runtime: InvestigateRuntime): InvestigateTempoPort {
  if (runtime.options.tempo === undefined || runtime.options.tempo === null) {
    throw new InvestigateError(503, "Tempo is not configured");
  }
  return runtime.options.tempo;
}

async function runTraces(
  runtime: InvestigateRuntime,
  input: InvestigateTracesInput,
  request: Request,
): Promise<InvestigateTracesResponse> {
  await assertAuthorized(request, runtime.options.verifyOperator);
  const tempo = requireTempo(runtime);
  const parsed = InvestigateTracesInputSchema.parse(input);
  const range = requireBoundedRange(
    parsed.fromMs,
    parsed.toMs,
    runtime.nowMs(),
  );
  const traceQl = buildGeneralTraceQl(parsed);
  const result = await runtime.semaphore.run(() =>
    tempo.search({
      query: traceQl,
      start: toContractDate(
        Temporal.Instant.fromEpochMilliseconds(range.fromMs),
      ),
      end: toContractDate(Temporal.Instant.fromEpochMilliseconds(range.toMs)),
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
      tempoUid: runtime.uids.tempo,
      range,
    }),
  };
}

async function runTraceById(
  runtime: InvestigateRuntime,
  rawTraceId: string,
  request: Request,
): Promise<InvestigateTraceDetailResponse> {
  await assertAuthorized(request, runtime.options.verifyOperator);
  const tempo = requireTempo(runtime);
  const traceId = InvestigateTraceIdSchema.parse(rawTraceId);
  const rawTrace = await runtime.semaphore.run(() => tempo.getTrace(traceId));
  if (rawTrace === null) {
    throw new InvestigateError(404, "Trace not found");
  }
  const waterfall = normalizeOtlpTraceToWaterfall(rawTrace);
  return {
    traceId: waterfall.traceId,
    totalDurationMs: waterfall.totalDurationMs,
    spans: cloneWaterfallSpans(waterfall.spans),
    grafanaExploreUrl: grafanaExploreTracesUrl({
      query: traceId,
      tempoUid: runtime.uids.tempo,
    }),
  };
}

export function createInvestigateHandlers(
  options: InvestigateRoutesOptions,
): InvestigateHandlers {
  const runtime: InvestigateRuntime = {
    options,
    semaphore: new QuerySemaphore(
      options.maxConcurrency ?? DEFAULT_CONCURRENCY,
    ),
    services: options.services ?? new ServiceIndex(),
    uids: options.grafanaUids ?? {
      prometheus: "prometheus",
      loki: "loki",
      tempo: "tempo",
    },
    nowMs: options.nowMs ?? (() => Temporal.Now.instant().epochMilliseconds),
  };
  return {
    metrics: (input, request, signal) =>
      runMetrics(runtime, input, request, signal),
    logs: (input, request, signal) => runLogs(runtime, input, request, signal),
    traces: (input, request) => runTraces(runtime, input, request),
    traceById: (rawTraceId, request) =>
      runTraceById(runtime, rawTraceId, request),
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
  app.get("/api/v1/investigate/metrics", (context) =>
    respondJson(context, () =>
      handlers.metrics(
        context.req.query(),
        context.req.raw,
        context.req.raw.signal,
      ),
    ),
  );
  app.get("/api/v1/investigate/logs", (context) =>
    respondJson(context, () =>
      handlers.logs(
        context.req.query(),
        context.req.raw,
        context.req.raw.signal,
      ),
    ),
  );
  app.get("/api/v1/investigate/traces", (context) =>
    respondJson(context, () =>
      handlers.traces(context.req.query(), context.req.raw),
    ),
  );
  app.get("/api/v1/investigate/traces/:traceId", (context) =>
    respondJson(context, () =>
      handlers.traceById(context.req.param("traceId"), context.req.raw),
    ),
  );
}
