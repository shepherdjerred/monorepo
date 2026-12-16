import {
  Button,
  LogStreamViewer,
  MetricChart,
  State,
  type LogEntry,
  type MetricChartRange,
  type MetricChartSeries,
} from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { PlayIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";

import { themeStore } from "#client/theme.ts";

export type MetricPreset = "cpu" | "memory" | "restarts" | "errors";

const MetricsResponseSchema = z.object({
  query: z.string(),
  fromMs: z.number(),
  toMs: z.number(),
  stepSeconds: z.number(),
  series: z.array(
    z.object({
      name: z.string(),
      points: z.array(z.tuple([z.number(), z.number().nullable()])),
    }),
  ),
  grafanaExploreUrl: z.string(),
});

const LogsResponseSchema = z.object({
  query: z.string(),
  fromMs: z.number(),
  toMs: z.number(),
  entries: z.array(
    z.object({
      id: z.string(),
      timestampMs: z.number(),
      severity: z.enum(["error", "warning", "info", "ok", "unknown"]),
      levelLabel: z.string().optional(),
      service: z.string().optional(),
      message: z.string(),
      labels: z.record(z.string(), z.string()).optional(),
      fields: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
  grafanaExploreUrl: z.string(),
});

function toLogEntries(
  raw: z.infer<typeof LogsResponseSchema>["entries"],
): readonly LogEntry[] {
  return raw.map((entry) => ({
    id: entry.id,
    timestampMs: entry.timestampMs,
    severity: entry.severity,
    message: entry.message,
    ...(entry.levelLabel === undefined ? {} : { levelLabel: entry.levelLabel }),
    ...(entry.service === undefined ? {} : { service: entry.service }),
    ...(entry.labels === undefined ? {} : { labels: entry.labels }),
    ...(entry.fields === undefined ? {} : { fields: entry.fields }),
  }));
}

export function InvestigateMetricsTab({
  serviceId,
  namespace,
  range,
  rangeLabel,
  preset,
  onPresetChange,
  promInput,
  onPromInputChange,
  submittedProm,
  onSubmitProm,
  onRangeSelect,
  onResolvedQuery,
}: {
  readonly serviceId?: string | undefined;
  readonly namespace?: string | undefined;
  readonly range: MetricChartRange;
  readonly rangeLabel: string;
  readonly preset: MetricPreset;
  readonly onPresetChange: (preset: MetricPreset) => void;
  readonly promInput: string;
  readonly onPromInputChange: (value: string) => void;
  readonly submittedProm: string;
  readonly onSubmitProm: (value: string) => void;
  readonly onRangeSelect: (range: MetricChartRange) => void;
  readonly onResolvedQuery: (query: string) => void;
}): React.JSX.Element {
  const metricsQuery = useQuery({
    queryKey: [
      "investigate-metrics",
      serviceId ?? "",
      namespace ?? "",
      preset,
      submittedProm,
      range.fromMs,
      range.toMs,
    ],
    retry: false,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({
        fromMs: String(range.fromMs),
        toMs: String(range.toMs),
        preset,
      });
      if (submittedProm.trim() !== "")
        params.set("query", submittedProm.trim());
      if (serviceId !== undefined && serviceId !== "") {
        params.set("service", serviceId);
      }
      if (namespace !== undefined && namespace !== "") {
        params.set("namespace", namespace);
      }
      const response = await globalThis.fetch(
        `/api/v1/investigate/metrics?${params.toString()}`,
        { headers: { accept: "application/json" }, signal },
      );
      if (!response.ok) {
        throw new Error(
          `Metrics query failed (HTTP ${String(response.status)})`,
        );
      }
      const parsed = MetricsResponseSchema.parse(await response.json());
      onResolvedQuery(parsed.query);
      return parsed;
    },
  });

  const series: readonly MetricChartSeries[] = metricsQuery.data?.series ?? [];

  return (
    <>
      <div className="inv-presets" role="group" aria-label="Metric presets">
        {(
          [
            ["cpu", "CPU"],
            ["memory", "Memory"],
            ["restarts", "Restarts"],
            ["errors", "HTTP 5xx"],
          ] as const
        ).map(([key, label]) => (
          <Button
            key={key}
            variant={
              preset === key && submittedProm === "" ? "primary" : "default"
            }
            onClick={() => {
              onPresetChange(key);
              onPromInputChange("");
              onSubmitProm("");
            }}
          >
            {label}
          </Button>
        ))}
        <span className="inv-range-note">
          Drag on chart to zoom all tabs ({rangeLabel})
        </span>
      </div>
      <form
        className="inv-query-bar"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmitProm(promInput);
        }}
      >
        <input
          type="text"
          className="inv-query-input"
          aria-label="PromQL query"
          value={promInput}
          onChange={(event) => {
            onPromInputChange(event.target.value);
          }}
          placeholder={metricsQuery.data?.query ?? "Custom PromQL expression…"}
        />
        <Button type="submit" variant="primary">
          <PlayIcon aria-hidden="true" />
          Run PromQL
        </Button>
      </form>
      <div className="inv-stage">
        {metricsQuery.isPending ? (
          <State kind="loading">Querying Prometheus…</State>
        ) : metricsQuery.isError ? (
          <State kind="error">
            {metricsQuery.error instanceof Error
              ? metricsQuery.error.message
              : "Prometheus query failed."}
          </State>
        ) : (
          <MetricChart
            label={metricsQuery.data.query}
            series={series}
            unit={preset === "memory" ? "bytes" : "number"}
            height={260}
            themeStore={themeStore}
            onRangeSelect={onRangeSelect}
          />
        )}
      </div>
    </>
  );
}

export function InvestigateLogsTab({
  serviceId,
  namespace,
  range,
  logInput,
  onLogInputChange,
  submittedLog,
  onSubmitLog,
  onResolvedQuery,
}: {
  readonly serviceId?: string | undefined;
  readonly namespace?: string | undefined;
  readonly range: MetricChartRange;
  readonly logInput: string;
  readonly onLogInputChange: (value: string) => void;
  readonly submittedLog: string;
  readonly onSubmitLog: (value: string) => void;
  readonly onResolvedQuery: (query: string) => void;
}): React.JSX.Element {
  const [logSearch, setLogSearch] = useState("");

  const logsQuery = useQuery({
    queryKey: [
      "investigate-logs",
      serviceId ?? "",
      namespace ?? "",
      submittedLog,
      logSearch,
      range.fromMs,
      range.toMs,
    ],
    retry: false,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({
        fromMs: String(range.fromMs),
        toMs: String(range.toMs),
        limit: "200",
      });
      if (submittedLog.trim() !== "") params.set("query", submittedLog.trim());
      if (logSearch.trim() !== "") params.set("search", logSearch.trim());
      if (serviceId !== undefined && serviceId !== "") {
        params.set("service", serviceId);
      }
      if (namespace !== undefined && namespace !== "") {
        params.set("namespace", namespace);
      }
      const response = await globalThis.fetch(
        `/api/v1/investigate/logs?${params.toString()}`,
        { headers: { accept: "application/json" }, signal },
      );
      if (!response.ok) {
        throw new Error(`Logs query failed (HTTP ${String(response.status)})`);
      }
      const parsed = LogsResponseSchema.parse(await response.json());
      onResolvedQuery(parsed.query);
      return parsed;
    },
  });

  return (
    <>
      <form
        className="inv-query-bar"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmitLog(logInput);
        }}
      >
        <input
          type="text"
          className="inv-query-input"
          aria-label="LogQL query"
          value={logInput}
          onChange={(event) => {
            onLogInputChange(event.target.value);
          }}
          placeholder={logsQuery.data?.query ?? '{namespace=~".+"} |= "error"'}
        />
        <input
          type="search"
          className="inv-select"
          aria-label="Filter log text"
          value={logSearch}
          onChange={(event) => {
            setLogSearch(event.target.value);
          }}
          placeholder="Contains text…"
        />
        <Button type="submit" variant="primary">
          <PlayIcon aria-hidden="true" />
          Run LogQL
        </Button>
      </form>
      <div className="inv-stage">
        {logsQuery.isPending ? (
          <State kind="loading">Querying Loki logs…</State>
        ) : logsQuery.isError ? (
          <State kind="error">
            {logsQuery.error instanceof Error
              ? logsQuery.error.message
              : "Loki query failed."}
          </State>
        ) : (
          <LogStreamViewer
            entries={toLogEntries(logsQuery.data.entries)}
            label="Investigate log stream"
          />
        )}
      </div>
    </>
  );
}
