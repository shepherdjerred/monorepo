import {
  LogStreamViewer,
  StatusGlyph,
  TraceWaterfall,
  type LogEntry,
  type Severity,
  type TraceSpan,
} from "@shepherdjerred/console-ui";
import { z } from "zod";

import { UplotChart, type ChartSeries } from "#client/charts/uplot-chart.tsx";
import type { Previews } from "#shared/schema";

const PREVIEW_STATUS: Readonly<
  Record<
    Previews["prometheus"]["status"],
    { readonly tone: Severity; readonly label: string }
  >
> = {
  available: { tone: "ok", label: "Available" },
  error: { tone: "error", label: "Error" },
  unavailable: { tone: "unknown", label: "Unavailable" },
};

const PrometheusMatrixBodySchema = z.object({
  resultType: z.literal("matrix"),
  result: z.array(
    z.object({
      metric: z.record(z.string(), z.string()),
      values: z.array(z.tuple([z.number(), z.string()])),
    }),
  ),
});

const PrometheusMatrixEnvelopeSchema = z.union([
  PrometheusMatrixBodySchema,
  z
    .object({ data: PrometheusMatrixBodySchema })
    .transform((envelope) => envelope.data),
]);

const LokiStreamsBodySchema = z.object({
  resultType: z.literal("streams").optional(),
  result: z.array(
    z.object({
      stream: z.record(z.string(), z.string()).default({}),
      values: z.array(z.tuple([z.string(), z.string()])),
    }),
  ),
});

const LokiStreamsEnvelopeSchema = z.union([
  LokiStreamsBodySchema,
  z
    .object({ data: LokiStreamsBodySchema })
    .transform((envelope) => envelope.data),
]);

const TempoAttrSchema = z.object({
  key: z.string(),
  value: z.record(z.string(), z.unknown()).optional(),
});

const TempoRawSpanSchema = z.object({
  spanId: z.string(),
  parentSpanId: z.string().optional(),
  name: z.string().default("span"),
  startTimeUnixNano: z.union([z.string(), z.number()]).default("0"),
  endTimeUnixNano: z.union([z.string(), z.number()]).default("0"),
  status: z
    .object({
      code: z.union([z.number(), z.string()]).optional(),
      message: z.string().optional(),
    })
    .optional(),
  attributes: z.array(TempoAttrSchema).optional(),
});

const TempoBatchSchema = z.object({
  resource: z
    .object({ attributes: z.array(TempoAttrSchema).optional() })
    .optional(),
  scopeSpans: z
    .array(
      z.object({
        scope: z.object({ name: z.string().optional() }).optional(),
        spans: z.array(TempoRawSpanSchema).default([]),
      }),
    )
    .default([]),
});

const TempoPreviewEnvelopeSchema = z.object({
  batches: z.array(TempoBatchSchema).optional(),
  resourceSpans: z.array(TempoBatchSchema).optional(),
});

function formatMetricName(
  metric: Readonly<Record<string, string>>,
  fallbackIndex: number,
): string {
  const entries = Object.entries(metric).filter(([key]) => key !== "__name__");
  return entries.length > 0
    ? entries.map(([key, val]) => `${key}="${val}"`).join(", ")
    : (metric["__name__"] ?? `series ${String(fallbackIndex + 1)}`);
}

export function parsePrometheusMatrixSeries(
  raw: unknown,
): readonly ChartSeries[] | null {
  const parsed = PrometheusMatrixEnvelopeSchema.safeParse(raw);
  if (!parsed.success || parsed.data.result.length === 0) return null;
  const usedNames = new Set<string>();
  const series: ChartSeries[] = [];
  for (const [index, entry] of parsed.data.result.entries()) {
    const points: [number, number][] = [];
    for (const [timestamp, rawValue] of entry.values) {
      const numeric = Number(rawValue);
      if (Number.isFinite(timestamp) && Number.isFinite(numeric)) {
        points.push([timestamp, numeric]);
      }
    }
    if (points.length === 0) continue;
    const baseName = formatMetricName(entry.metric, index);
    const name = usedNames.has(baseName)
      ? `${baseName} (${String(index + 1)})`
      : baseName;
    usedNames.add(name);
    series.push({ name, points });
  }
  return series.length > 0 ? series : null;
}

function parseNsToMs(raw: string | number): number {
  try {
    return Number(BigInt(String(raw)) / 1_000_000n);
  } catch {
    return 0;
  }
}

function lokiLevelToSeverity(level: string): Severity {
  if (level === "error" || level === "fatal" || level === "critical") {
    return "error";
  }
  if (level === "warn" || level === "warning") return "warning";
  if (level === "info" || level === "debug") return "info";
  return "unknown";
}

function parseLokiPreviewEntries(raw: unknown): readonly LogEntry[] | null {
  const parsed = LokiStreamsEnvelopeSchema.safeParse(raw);
  if (!parsed.success || parsed.data.result.length === 0) return null;
  const entries: LogEntry[] = [];
  let seq = 0;
  for (const stream of parsed.data.result) {
    const level = (
      stream.stream["detected_level"] ??
      stream.stream["level"] ??
      ""
    ).toLowerCase();
    const severity = lokiLevelToSeverity(level);
    const service =
      stream.stream["service_name"] ??
      stream.stream["container"] ??
      stream.stream["namespace"];
    for (const [tsNs, line] of stream.values) {
      seq += 1;
      entries.push({
        id: `${tsNs}-${String(seq)}`,
        timestampMs: parseNsToMs(tsNs),
        severity,
        ...(service === undefined ? {} : { service }),
        message: line,
        labels: stream.stream,
      });
    }
  }
  return entries.length > 0 ? entries : null;
}

function extractOtlpValue(val: Record<string, unknown> | undefined): unknown {
  if (val === undefined) return "";
  if ("stringValue" in val) return val["stringValue"];
  if ("intValue" in val) return Number(val["intValue"]);
  if ("doubleValue" in val) return Number(val["doubleValue"]);
  if ("boolValue" in val) return Boolean(val["boolValue"]);
  return val;
}

function mapRawSpanStatus(
  code: number | string | undefined,
): "ok" | "error" | "unset" {
  if (code === 2 || code === "STATUS_CODE_ERROR") return "error";
  if (code === 1 || code === "STATUS_CODE_OK") return "ok";
  return "unset";
}

type FlatTempoSpan = {
  readonly spanId: string;
  readonly parentSpanId: string | null;
  readonly name: string;
  readonly service: string;
  readonly scopeName: string | null;
  readonly startMs: number;
  readonly endMs: number;
  readonly status: "ok" | "error" | "unset";
  readonly statusMessage: string | null;
  readonly attributes: Record<string, unknown>;
};

function flattenTempoBatch(
  batch: z.infer<typeof TempoBatchSchema>,
): FlatTempoSpan[] {
  const resAttrs = Object.fromEntries(
    (batch.resource?.attributes ?? []).map((a) => [
      a.key,
      extractOtlpValue(a.value),
    ]),
  );
  const service =
    typeof resAttrs["service.name"] === "string"
      ? resAttrs["service.name"]
      : "unknown";
  const result: FlatTempoSpan[] = [];
  for (const scopeSpan of batch.scopeSpans) {
    for (const span of scopeSpan.spans) {
      result.push({
        spanId: span.spanId,
        parentSpanId:
          span.parentSpanId === undefined || span.parentSpanId === ""
            ? null
            : span.parentSpanId,
        name: span.name,
        service,
        scopeName: scopeSpan.scope?.name ?? null,
        startMs: parseNsToMs(span.startTimeUnixNano),
        endMs: parseNsToMs(span.endTimeUnixNano),
        status: mapRawSpanStatus(span.status?.code),
        statusMessage: span.status?.message ?? null,
        attributes: Object.fromEntries(
          (span.attributes ?? []).map((a) => [
            a.key,
            extractOtlpValue(a.value),
          ]),
        ),
      });
    }
  }
  return result;
}

function parseTempoPreviewSpans(raw: unknown): readonly TraceSpan[] | null {
  const parsed = TempoPreviewEnvelopeSchema.safeParse(raw);
  if (!parsed.success) return null;
  const batches = parsed.data.batches ?? parsed.data.resourceSpans ?? [];
  const flat = batches.flatMap((batch) => flattenTempoBatch(batch));
  if (flat.length === 0) return null;
  const minStart = Math.min(...flat.map((s) => s.startMs));
  const byId = new Map(flat.map((s) => [s.spanId, s]));
  const depthOf = (id: string, seen = new Set<string>()): number => {
    if (seen.has(id)) return 0;
    seen.add(id);
    const parentId = byId.get(id)?.parentSpanId;
    if (parentId === undefined || parentId === null || !byId.has(parentId)) {
      return 0;
    }
    return depthOf(parentId, seen) + 1;
  };
  return flat
    .toSorted((a, b) => a.startMs - b.startMs)
    .map((span) => ({
      spanId: span.spanId,
      parentSpanId: span.parentSpanId,
      name: span.name,
      service: span.service,
      scopeName: span.scopeName,
      depth: depthOf(span.spanId),
      offsetMs: Math.max(0, span.startMs - minStart),
      durationMs: Math.max(0, span.endMs - span.startMs),
      status: span.status,
      statusMessage: span.statusMessage,
      attributes: span.attributes,
    }));
}

function PreviewBody({
  title,
  query,
  data,
  resolvedKind,
}: {
  readonly title: string;
  readonly query: string;
  readonly data: unknown;
  readonly resolvedKind?: "prometheus" | "loki" | "tempo" | undefined;
}): React.JSX.Element {
  const rawJson = JSON.stringify(data, null, 2);
  if (resolvedKind === "prometheus") {
    const matrixSeries = parsePrometheusMatrixSeries(data);
    if (matrixSeries !== null) {
      return (
        <>
          <div className="query-chart">
            <UplotChart
              height={200}
              label={`${title}: ${query}`}
              series={matrixSeries}
              unit="count"
            />
          </div>
          <details className="query-raw">
            <summary className="query-raw-summary">Raw Prometheus JSON</summary>
            <pre>{rawJson}</pre>
          </details>
        </>
      );
    }
  }
  if (resolvedKind === "loki") {
    const lokiEntries = parseLokiPreviewEntries(data);
    if (lokiEntries !== null) {
      return (
        <>
          <LogStreamViewer
            entries={lokiEntries}
            label={`${title} logs`}
            maxHeight={280}
          />
          <details className="query-raw">
            <summary className="query-raw-summary">Raw Loki JSON</summary>
            <pre>{rawJson}</pre>
          </details>
        </>
      );
    }
  }
  if (resolvedKind === "tempo") {
    const tempoSpans = parseTempoPreviewSpans(data);
    if (tempoSpans !== null) {
      return (
        <>
          <TraceWaterfall spans={tempoSpans} />
          <details className="query-raw">
            <summary className="query-raw-summary">Raw Tempo JSON</summary>
            <pre>{rawJson}</pre>
          </details>
        </>
      );
    }
  }
  return <pre>{rawJson}</pre>;
}

export function Preview({
  title,
  value,
  enablePrometheusChart = false,
  kind,
}: {
  title: string;
  value: Previews["prometheus"];
  enablePrometheusChart?: boolean;
  kind?: "prometheus" | "loki" | "tempo";
}): React.JSX.Element {
  const resolvedKind =
    kind ?? (enablePrometheusChart ? "prometheus" : undefined);

  return (
    <section className="preview">
      <div className="preview-heading">
        <h3>{title}</h3>
        <StatusGlyph
          severity={PREVIEW_STATUS[value.status].tone}
          label={PREVIEW_STATUS[value.status].label}
        />
      </div>
      {value.status === "available" ? (
        <>
          <code>{value.query}</code>
          <PreviewBody
            title={title}
            query={value.query}
            data={value.data}
            resolvedKind={resolvedKind}
          />
        </>
      ) : (
        <p>{value.reason}</p>
      )}
    </section>
  );
}
