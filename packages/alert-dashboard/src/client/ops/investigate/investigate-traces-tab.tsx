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

import { trpcClient, useTRPC } from "#client/trpc.ts";
import type {
  InvestigateTraceDetailResponse,
  InvestigateTracesResponse,
} from "#shared/investigate-schema";

type TraceSummary = InvestigateTracesResponse["traces"][number];

function toTraceSpans(
  raw: InvestigateTraceDetailResponse["spans"],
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
  const trpc = useTRPC();
  const detailQuery = useQuery(
    trpc.investigate.traceById.queryOptions(
      { traceId: activeTraceId ?? "0000000000000000" },
      {
        enabled: activeTraceId !== null,
        retry: false,
      },
    ),
  );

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

function buildTracesInput(params: {
  readonly range: MetricChartRange;
  readonly traceStatus: "all" | "ok" | "error";
  readonly submittedTrace: string;
  readonly serviceId: string | undefined;
  readonly minDurationMs: string;
}) {
  const trimmedTrace = params.submittedTrace.trim();
  const parsedMin = Number(params.minDurationMs);
  return {
    fromMs: params.range.fromMs,
    toMs: params.range.toMs,
    status: params.traceStatus,
    limit: 40,
    ...(trimmedTrace === "" ? {} : { query: trimmedTrace }),
    ...(params.serviceId !== undefined && params.serviceId !== ""
      ? { service: params.serviceId }
      : {}),
    ...(params.minDurationMs.trim() !== "" && parsedMin > 0
      ? { minDurationMs: Math.round(parsedMin) }
      : {}),
  };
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
  const trpc = useTRPC();
  const [traceStatus, setTraceStatus] = useState<"all" | "ok" | "error">("all");
  const [minDurationMs, setMinDurationMs] = useState("");
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);

  const tracesInput = buildTracesInput({
    range,
    traceStatus,
    submittedTrace,
    serviceId,
    minDurationMs,
  });
  const tracesQuery = useQuery({
    queryKey: trpc.investigate.traces.queryKey(tracesInput),
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await trpcClient.investigate.traces.query(tracesInput, {
        signal,
      });
      onResolvedQuery(result.query);
      return result;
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
