import { Temporal } from "@js-temporal/polyfill";
import { UpstreamError } from "@shepherdjerred/ops-clients/http.ts";
import type { TempoClient } from "@shepherdjerred/ops-clients/tempo.ts";

import {
  grafanaExploreTracesUrl,
  type GrafanaDatasourceUids,
} from "#domain/ops-links";
import {
  InvestigateTraceIdSchema,
  InvestigateTracesInputSchema,
  type InvestigateTraceDetailResponse,
  type InvestigateTracesInput,
  type InvestigateTracesResponse,
} from "#shared/investigate-schema";
import { toContractDate } from "#shared/time";
import {
  buildGeneralTraceQl,
  cloneWaterfallSpans,
  normalizeOtlpTraceToWaterfall,
  type QuerySemaphore,
} from "#server/investigate-helpers";

export type InvestigateTempoPort = Pick<TempoClient, "search" | "getTrace">;

export type InvestigateErrorStatus = 400 | 401 | 403 | 404 | 499 | 502 | 503;

export class InvestigateError extends Error {
  constructor(
    readonly status: InvestigateErrorStatus,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "InvestigateError";
  }
}

type TempoQueryRuntime = {
  readonly tempo: InvestigateTempoPort | null | undefined;
  readonly semaphore: QuerySemaphore;
  readonly uids: GrafanaDatasourceUids;
  readonly requireRange: (
    fromMs: number | undefined,
    toMs: number | undefined,
  ) => { readonly fromMs: number; readonly toMs: number };
};

function requireTempo(runtime: TempoQueryRuntime): InvestigateTempoPort {
  if (runtime.tempo === undefined || runtime.tempo === null) {
    throw new InvestigateError(503, "Tempo is not configured");
  }
  return runtime.tempo;
}

function errorName(error: unknown): string | undefined {
  return error instanceof Error || error instanceof DOMException
    ? error.name
    : undefined;
}

async function runTempoQuery<T>(
  operation: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    const name = errorName(error);
    if (name === "AbortError" || signal?.aborted === true) {
      throw new InvestigateError(499, "Trace request cancelled");
    }
    if (name === "TimeoutError") {
      throw new InvestigateError(502, "Tempo request timed out", {
        cause: error,
      });
    }
    if (error instanceof UpstreamError) {
      throw new InvestigateError(502, "Tempo is currently unavailable", {
        cause: error,
      });
    }
    throw error;
  }
}

export async function runInvestigateTraces(
  runtime: TempoQueryRuntime,
  input: InvestigateTracesInput,
  signal?: AbortSignal,
): Promise<InvestigateTracesResponse> {
  const tempo = requireTempo(runtime);
  const parsed = InvestigateTracesInputSchema.parse(input);
  const range = runtime.requireRange(parsed.fromMs, parsed.toMs);
  const traceQl = buildGeneralTraceQl(parsed);
  const result = await runtime.semaphore.run(() =>
    runTempoQuery(
      () =>
        tempo.search({
          query: traceQl,
          start: toContractDate(
            Temporal.Instant.fromEpochMilliseconds(range.fromMs),
          ),
          end: toContractDate(
            Temporal.Instant.fromEpochMilliseconds(range.toMs),
          ),
          limit: parsed.limit,
          ...(signal === undefined ? {} : { signal }),
        }),
      signal,
    ),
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

export async function runInvestigateTraceById(
  runtime: TempoQueryRuntime,
  rawTraceId: string,
  signal?: AbortSignal,
): Promise<InvestigateTraceDetailResponse> {
  const tempo = requireTempo(runtime);
  const traceId = InvestigateTraceIdSchema.parse(rawTraceId);
  const rawTrace = await runtime.semaphore.run(() =>
    runTempoQuery(() => tempo.getTrace(traceId, signal), signal),
  );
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
