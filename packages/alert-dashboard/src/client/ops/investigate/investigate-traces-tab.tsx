import {
  Button,
  State,
  StatusGlyph,
  TraceWaterfall,
  type MetricChartRange,
  type TraceSpan,
} from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { PlayIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";

const TracesResponseSchema = z.object({
  query: z.string(),
  fromMs: z.number(),
  toMs: z.number(),
  truncated: z.boolean(),
  traces: z.array(
    z.object({
      traceId: z.string(),
      rootServiceName: z.string(),
      rootTraceName: z.string(),
      startedAtMs: z.number(),
      durationMs: z.number(),
      spanCount: z.number().nullable(),
      errorCount: z.number(),
    }),
  ),
  grafanaExploreUrl: z.string(),
});

const TraceDetailResponseSchema = z.object({
  traceId: z.string(),
  totalDurationMs: z.number(),
  spans: z.array(
    z.object({
      spanId: z.string(),
      parentSpanId: z.string().nullable(),
      name: z.string(),
      service: z.string(),
      scopeName: z.string().nullable().optional(),
      depth: z.number(),
      offsetMs: z.number(),
      durationMs: z.number(),
      status: z.enum(["ok", "error", "unset"]),
      statusMessage: z.string().nullable().optional(),
      attributes: z.record(z.string(), z.unknown()).optional(),
      resourceAttributes: z.record(z.string(), z.unknown()).optional(),
      events: z
        .array(
          z.object({
            name: z.string(),
            timestampMs: z.number(),
            attributes: z.record(z.string(), z.unknown()).optional(),
          }),
        )
        .optional(),
    }),
  ),
  grafanaExploreUrl: z.string(),
});

type TraceSummary = z.infer<typeof TracesResponseSchema>["traces"][number];

function toTraceSpans(
  raw: z.infer<typeof TraceDetailResponseSchema>["spans"],
): readonly TraceSpan[] {
  return raw.map((span) => ({
    spanId: span.spanId,
    parentSpanId: span.parentSpanId,
    name: span.name,
    service: span.service,
    depth: span.depth,
    offsetMs: span.offsetMs,
    durationMs: span.durationMs,
    status: span.status,
    ...(span.scopeName === undefined ? {} : { scopeName: span.scopeName }),
    ...(span.statusMessage === undefined
      ? {}
      : { statusMessage: span.statusMessage }),
    ...(span.attributes === undefined ? {} : { attributes: span.attributes }),
    ...(span.resourceAttributes === undefined
      ? {}
      : { resourceAttributes: span.resourceAttributes }),
    ...(span.events === undefined
      ? {}
      : {
          events: span.events.map((evt) => ({
            name: evt.name,
            timestampMs: evt.timestampMs,
            ...(evt.attributes === undefined
              ? {}
              : { attributes: evt.attributes }),
          })),
        }),
  }));
}

function TraceWaterfallPane({
  activeTraceId,
}: {
  readonly activeTraceId: string | null;
}): React.JSX.Element {
  const detailQuery = useQuery({
    queryKey: ["investigate-trace-detail", activeTraceId],
    enabled: activeTraceId !== null,
    retry: false,
    queryFn: async ({ signal }) => {
      if (activeTraceId === null) throw new Error("Missing traceId");
      const response = await globalThis.fetch(
        `/api/v1/investigate/traces/${encodeURIComponent(activeTraceId)}`,
        { headers: { accept: "application/json" }, signal },
      );
      if (!response.ok) {
        throw new Error(`Trace fetch failed (HTTP ${String(response.status)})`);
      }
      return TraceDetailResponseSchema.parse(await response.json());
    },
  });

  if (detailQuery.isPending) {
    return <State kind="loading">Loading trace waterfall…</State>;
  }
  if (detailQuery.isError) {
    return <State kind="error">Unable to load selected trace.</State>;
  }
  return (
    <TraceWaterfall
      spans={toTraceSpans(detailQuery.data.spans)}
      totalDurationMs={detailQuery.data.totalDurationMs}
    />
  );
}

function TraceList({
  traces,
  activeTraceId,
  onSelect,
}: {
  readonly traces: readonly TraceSummary[];
  readonly activeTraceId: string | null;
  readonly onSelect: (traceId: string) => void;
}): React.JSX.Element {
  return (
    <ul className="inv-trace-list" aria-label="Matching traces">
      {traces.map((trace) => (
        <li key={trace.traceId} className="inv-trace-row">
          <button
            type="button"
            className="inv-trace-btn"
            aria-pressed={trace.traceId === activeTraceId}
            onClick={() => {
              onSelect(trace.traceId);
            }}
          >
            <span className="inv-trace-name">
              {trace.rootServiceName} · {trace.rootTraceName}
            </span>
            <span className="inv-trace-meta">{trace.traceId.slice(0, 12)}</span>
            <span className="inv-trace-meta">
              {String(Math.round(trace.durationMs))}ms
            </span>
            <StatusGlyph
              severity={trace.errorCount > 0 ? "error" : "ok"}
              label={
                trace.errorCount > 0 ? `${String(trace.errorCount)} err` : "ok"
              }
            />
          </button>
        </li>
      ))}
    </ul>
  );
}

export function InvestigateTracesTab({
  serviceId,
  range,
  traceInput,
  onTraceInputChange,
  submittedTrace,
  onSubmitTrace,
  onResolvedQuery,
}: {
  readonly serviceId?: string | undefined;
  readonly range: MetricChartRange;
  readonly traceInput: string;
  readonly onTraceInputChange: (value: string) => void;
  readonly submittedTrace: string;
  readonly onSubmitTrace: (value: string) => void;
  readonly onResolvedQuery: (query: string) => void;
}): React.JSX.Element {
  const [traceStatus, setTraceStatus] = useState<"all" | "ok" | "error">("all");
  const [minDurationMs, setMinDurationMs] = useState("");
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);

  const tracesQuery = useQuery({
    queryKey: [
      "investigate-traces",
      serviceId ?? "",
      submittedTrace,
      traceStatus,
      minDurationMs,
      range.fromMs,
      range.toMs,
    ],
    retry: false,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({
        fromMs: String(range.fromMs),
        toMs: String(range.toMs),
        status: traceStatus,
        limit: "40",
      });
      if (submittedTrace.trim() !== "") {
        params.set("query", submittedTrace.trim());
      }
      if (serviceId !== undefined && serviceId !== "") {
        params.set("service", serviceId);
      }
      const parsedMin = Number(minDurationMs);
      if (minDurationMs.trim() !== "" && parsedMin > 0) {
        params.set("minDurationMs", String(Math.round(parsedMin)));
      }
      const response = await globalThis.fetch(
        `/api/v1/investigate/traces?${params.toString()}`,
        { headers: { accept: "application/json" }, signal },
      );
      if (!response.ok) {
        throw new Error(
          `Traces query failed (HTTP ${String(response.status)})`,
        );
      }
      const parsed = TracesResponseSchema.parse(await response.json());
      onResolvedQuery(parsed.query);
      return parsed;
    },
  });

  const activeTraceId =
    selectedTraceId ?? tracesQuery.data?.traces[0]?.traceId ?? null;

  return (
    <>
      <form
        className="inv-query-bar"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmitTrace(traceInput);
        }}
      >
        <input
          type="text"
          className="inv-query-input"
          aria-label="TraceQL query"
          value={traceInput}
          onChange={(event) => {
            onTraceInputChange(event.target.value);
          }}
          placeholder={
            tracesQuery.data?.query ?? "{ status = error && duration > 200ms }"
          }
        />
        <select
          className="inv-select"
          aria-label="Trace status filter"
          value={traceStatus}
          onChange={(event) => {
            const value = event.target.value;
            setTraceStatus(value === "ok" || value === "error" ? value : "all");
          }}
        >
          <option value="all">All statuses</option>
          <option value="error">Errors only</option>
          <option value="ok">OK only</option>
        </select>
        <input
          type="number"
          min={0}
          className="inv-select"
          aria-label="Minimum duration in ms"
          value={minDurationMs}
          onChange={(event) => {
            setMinDurationMs(event.target.value);
          }}
          placeholder="Min ms"
        />
        <Button type="submit" variant="primary">
          <PlayIcon aria-hidden="true" />
          Search Tempo
        </Button>
      </form>
      <div className="inv-stage">
        {tracesQuery.isPending ? (
          <State kind="loading">Searching Tempo traces…</State>
        ) : tracesQuery.isError ? (
          <State kind="error">
            {tracesQuery.error instanceof Error
              ? tracesQuery.error.message
              : "Tempo trace search failed."}
          </State>
        ) : tracesQuery.data.traces.length === 0 ? (
          <State kind="empty">No traces matched in this time window.</State>
        ) : (
          <div className="inv-traces-grid">
            <TraceList
              traces={tracesQuery.data.traces}
              activeTraceId={activeTraceId}
              onSelect={setSelectedTraceId}
            />
            <TraceWaterfallPane activeTraceId={activeTraceId} />
          </div>
        )}
      </div>
    </>
  );
}
