import { LokiStreamsDataSchema } from "@shepherdjerred/ops-clients/loki.ts";
import type {
  OtlpSpan,
  OtlpTrace,
} from "@shepherdjerred/ops-clients/tempo-trace.ts";
import type { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import { z } from "zod";

export const MAX_RANGE_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_LOG_LINES = 500;

const LokiStreamsPayloadSchema = z.object({
  data: LokiStreamsDataSchema,
});

const JsonObjectSchema = z.record(z.string(), z.unknown());

export type NormalizedLogEntry = {
  readonly id: string;
  readonly timestampMs: number;
  readonly severity: "error" | "warning" | "info" | "ok" | "unknown";
  readonly levelLabel: string;
  readonly service?: string;
  readonly message: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly fields?: Readonly<Record<string, unknown>>;
};

export function resolveBoundedRange(
  fromMs: number | undefined,
  toMs: number | undefined,
  nowMs: number,
): { fromMs: number; toMs: number } | { error: string } {
  const end = toMs ?? nowMs;
  const start = fromMs ?? end - 60 * 60 * 1000;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
    return { error: "fromMs must precede toMs" };
  }
  if (end - start > MAX_RANGE_MS) {
    return { error: "Range exceeds maximum of 30 days" };
  }
  return { fromMs: Math.trunc(start), toMs: Math.trunc(end) };
}

function escapeRegexLiteral(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

export function resolveNamespaces(
  services: ServiceIndex,
  serviceId: string | undefined,
  namespace: string | undefined,
): string[] {
  if (namespace !== undefined && namespace !== "") {
    return [namespace];
  }
  if (serviceId !== undefined && serviceId !== "") {
    const svc = services.byId(serviceId);
    if (svc !== undefined && svc.namespaces.length > 0) {
      return [...svc.namespaces];
    }
    return [serviceId];
  }
  return [];
}

export function buildPresetPromQl(
  preset: "cpu" | "memory" | "restarts" | "errors",
  namespaces: readonly string[],
): string {
  const nsSelector =
    namespaces.length === 0
      ? 'namespace=~".+"'
      : `namespace=~"${namespaces.map((ns) => escapeRegexLiteral(ns)).join("|")}"`;
  switch (preset) {
    case "cpu":
      return `sum by (pod) (rate(container_cpu_usage_seconds_total{${nsSelector}, container!=""}[5m]))`;
    case "memory":
      return `sum by (pod) (container_memory_working_set_bytes{${nsSelector}, container!=""})`;
    case "restarts":
      return `sum by (pod) (increase(kube_pod_container_status_restarts_total{${nsSelector}}[15m]))`;
    case "errors":
      return `sum by (namespace) (rate(http_requests_total{${nsSelector}, status=~"5.."}[5m]))`;
  }
}

export function buildDefaultLogQl(
  namespaces: readonly string[],
  search: string | undefined,
): string {
  const selector =
    namespaces.length === 0
      ? '{namespace=~".+"}'
      : `{namespace=~"${namespaces.map((ns) => escapeRegexLiteral(ns)).join("|")}"}`;
  if (search === undefined || search === "") {
    return selector;
  }
  return `${selector} |= ${JSON.stringify(search)}`;
}

export function buildGeneralTraceQl(input: {
  readonly query?: string | undefined;
  readonly service?: string | undefined;
  readonly status: "all" | "ok" | "error";
  readonly minDurationMs?: number | undefined;
}): string {
  const filterClauses: string[] = [];
  if (input.status === "error") {
    filterClauses.push("status = error");
  } else if (input.status === "ok") {
    filterClauses.push("status = ok");
  }
  if (input.minDurationMs !== undefined && input.minDurationMs > 0) {
    filterClauses.push(
      `duration >= ${String(Math.round(input.minDurationMs))}ms`,
    );
  }
  if (input.query !== undefined && input.query !== "") {
    if (filterClauses.length === 0) return input.query;
    return `${input.query} && { ${filterClauses.join(" && ")} }`;
  }
  const clauses: string[] = [];
  if (input.service !== undefined && input.service !== "") {
    const escaped = input.service
      .replaceAll("\\", String.raw`\\`)
      .replaceAll('"', String.raw`\"`);
    clauses.push(`resource.service.name = "${escaped}"`);
  }
  clauses.push(...filterClauses);
  return clauses.length === 0 ? "{}" : `{ ${clauses.join(" && ")} }`;
}

function detectLogSeverity(
  labels: Readonly<Record<string, string>>,
  message: string,
  parsedFields?: Record<string, unknown>,
): {
  severity: "error" | "warning" | "info" | "ok" | "unknown";
  levelLabel: string;
} {
  const rawLevel =
    labels["detected_level"] ??
    labels["level"] ??
    (typeof parsedFields?.["level"] === "string"
      ? parsedFields["level"]
      : undefined) ??
    "";
  const level = rawLevel.toLowerCase();
  if (
    level === "error" ||
    level === "fatal" ||
    level === "critical" ||
    level === "err"
  ) {
    return { severity: "error", levelLabel: level.toUpperCase() };
  }
  if (level === "warn" || level === "warning") {
    return { severity: "warning", levelLabel: "WARN" };
  }
  if (level === "info" || level === "debug" || level === "trace") {
    return { severity: "info", levelLabel: level.toUpperCase() };
  }
  if (/\b(?:error|exception|fatal|panic)\b/iu.test(message)) {
    return { severity: "error", levelLabel: "ERROR" };
  }
  if (/\bwarn(?:ing)?\b/iu.test(message)) {
    return { severity: "warning", levelLabel: "WARN" };
  }
  return { severity: "unknown", levelLabel: "LOG" };
}

function parseTimestampNsToMs(tsNs: string): number {
  try {
    return Number(BigInt(tsNs) / 1_000_000n);
  } catch {
    return Number(tsNs) || 0;
  }
}

function parseStructuredLogLine(rawLine: string): {
  readonly message: string;
  readonly fields?: Record<string, unknown>;
} {
  if (!rawLine.startsWith("{") || !rawLine.endsWith("}")) {
    return { message: rawLine };
  }
  try {
    const parsed = JsonObjectSchema.safeParse(JSON.parse(rawLine));
    if (!parsed.success) return { message: rawLine };
    const fields = parsed.data;
    const message =
      typeof fields["message"] === "string"
        ? fields["message"]
        : typeof fields["msg"] === "string"
          ? fields["msg"]
          : rawLine;
    return { message, fields };
  } catch {
    return { message: rawLine };
  }
}

export function normalizeLokiStreamsPayload(
  raw: unknown,
): NormalizedLogEntry[] {
  const parsed = LokiStreamsPayloadSchema.safeParse(raw);
  if (!parsed.success) return [];
  const entries: NormalizedLogEntry[] = [];
  let seq = 0;
  for (const stream of parsed.data.data.result) {
    const service =
      stream.stream["service_name"] ??
      stream.stream["app"] ??
      stream.stream["container"] ??
      stream.stream["namespace"];
    for (const [tsNs, rawLine] of stream.values) {
      seq += 1;
      const { message, fields } = parseStructuredLogLine(rawLine);
      const { severity, levelLabel } = detectLogSeverity(
        stream.stream,
        message,
        fields,
      );
      entries.push({
        id: `${tsNs}-${String(seq)}`,
        timestampMs: parseTimestampNsToMs(tsNs),
        severity,
        levelLabel,
        ...(service === undefined ? {} : { service }),
        message,
        labels: stream.stream,
        ...(fields === undefined ? {} : { fields }),
      });
    }
  }
  return entries
    .toSorted((a, b) => b.timestampMs - a.timestampMs)
    .slice(0, MAX_LOG_LINES);
}

function nanoToMs(nano: string): number {
  try {
    return Number(BigInt(nano) / 1_000_000n);
  } catch {
    return 0;
  }
}

export function normalizeOtlpTraceToWaterfall(trace: OtlpTrace): {
  readonly traceId: string;
  readonly totalDurationMs: number;
  readonly spans: readonly {
    readonly spanId: string;
    readonly parentSpanId: string | null;
    readonly name: string;
    readonly service: string;
    readonly scopeName: string | null;
    readonly depth: number;
    readonly offsetMs: number;
    readonly durationMs: number;
    readonly status: "ok" | "error" | "unset";
    readonly statusMessage: string | null;
    readonly attributes: Readonly<Record<string, unknown>>;
    readonly resourceAttributes: Readonly<Record<string, unknown>>;
    readonly events: readonly {
      readonly name: string;
      readonly timestampMs: number;
      readonly attributes: Readonly<Record<string, unknown>>;
    }[];
  }[];
} {
  if (trace.spans.length === 0) {
    return { traceId: trace.traceId, totalDurationMs: 0, spans: [] };
  }
  const byId = new Map<string, OtlpSpan>(
    trace.spans.map((span) => [span.spanId, span]),
  );
  let minStart = Number.POSITIVE_INFINITY;
  let maxEnd = 0;
  for (const span of trace.spans) {
    const start = nanoToMs(span.startTimeUnixNano);
    const end = nanoToMs(span.endTimeUnixNano);
    if (start < minStart) minStart = start;
    if (end > maxEnd) maxEnd = end;
  }
  if (!Number.isFinite(minStart)) minStart = 0;

  const depthCache = new Map<string, number>();
  const depthOf = (spanId: string, seen = new Set<string>()): number => {
    const cached = depthCache.get(spanId);
    if (cached !== undefined) return cached;
    if (seen.has(spanId)) return 0;
    seen.add(spanId);
    const parentId = byId.get(spanId)?.parentSpanId;
    if (parentId === undefined || parentId === null || !byId.has(parentId)) {
      depthCache.set(spanId, 0);
      return 0;
    }
    const d = depthOf(parentId, seen) + 1;
    depthCache.set(spanId, d);
    return d;
  };

  const ordered = [...trace.spans].toSorted(
    (a, b) => nanoToMs(a.startTimeUnixNano) - nanoToMs(b.startTimeUnixNano),
  );

  return {
    traceId: trace.traceId,
    totalDurationMs: Math.max(1, maxEnd - minStart),
    spans: ordered.map((span) => {
      const start = nanoToMs(span.startTimeUnixNano);
      const end = nanoToMs(span.endTimeUnixNano);
      return {
        spanId: span.spanId,
        parentSpanId: span.parentSpanId,
        name: span.name,
        service: span.serviceName,
        scopeName: span.scopeName,
        depth: depthOf(span.spanId),
        offsetMs: Math.max(0, start - minStart),
        durationMs: Math.max(0, end - start),
        status: span.status,
        statusMessage: span.statusMessage,
        attributes: span.attributes,
        resourceAttributes: span.resourceAttributes,
        events: span.events.map((evt) => ({
          name: evt.name,
          timestampMs: nanoToMs(evt.timeUnixNano),
          attributes: evt.attributes,
        })),
      };
    }),
  };
}

export function metricSeriesName(
  metric: Readonly<Record<string, string>>,
  index: number,
): string {
  const entries = Object.entries(metric).filter(([key]) => key !== "__name__");
  if (entries.length > 0) {
    return entries.map(([key, val]) => `${key}="${val}"`).join(", ");
  }
  return metric["__name__"] ?? `series ${String(index + 1)}`;
}

export class QuerySemaphore {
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

export function cloneWaterfallSpans(
  spans: ReturnType<typeof normalizeOtlpTraceToWaterfall>["spans"],
) {
  return spans.map((span) => ({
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
  }));
}
