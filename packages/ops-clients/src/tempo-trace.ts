/** Traces as Tempo search and trace retrieval return them, after decoding. */

export type TraceSummary = {
  traceId: string;
  /** `service.name` of the root span, or `undefined` if it has not arrived. */
  rootServiceName: string | undefined;
  rootTraceName: string | undefined;
  startedAt: Date;
  durationMs: number;
  spanCount?: number | undefined;
  errorCount?: number | undefined;
  environment?: string | null | undefined;
  workloads?: string[] | undefined;
  providers?: string[] | undefined;
  models?: string[] | undefined;
  subject?: { kind: string; id: string } | null | undefined;
  inputTokens?: number | null | undefined;
  outputTokens?: number | null | undefined;
  cachedInputTokens?: number | null | undefined;
  hasToolIo?: boolean | undefined;
};

export type TraceSearch = {
  traces: TraceSummary[];
  /** True when Tempo returned a full page, so counts are lower bounds. */
  truncated: boolean;
};

export type OtlpSpanStatus = "ok" | "error" | "unset";

export type OtlpSpanEvent = {
  name: string;
  timeUnixNano: string;
  attributes: Record<string, unknown>;
};

export type OtlpSpan = {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind?: number | string | undefined;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  status: OtlpSpanStatus;
  statusMessage: string | null;
  serviceName: string;
  scopeName: string | null;
  attributes: Record<string, unknown>;
  resourceAttributes: Record<string, unknown>;
  events: OtlpSpanEvent[];
};

export type OtlpTrace = {
  traceId: string;
  spans: OtlpSpan[];
};
