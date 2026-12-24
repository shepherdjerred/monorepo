/** Tokens, cache savings and latency per UTC day, for the current slice. */
import { State, Tabs } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { UplotChart, type ChartSeries } from "#client/charts/uplot-chart.tsx";
import { groupedDailySpendQuery } from "#modules/llm/reports/api.ts";
import type { GroupedDailySpendRow } from "#modules/llm/reports/schema.ts";
import { splitPrompt } from "#modules/llm/traces/request-facts.ts";
import {
  DAILY_CHART_SYNC,
  dailyRange,
  daySeconds,
  daysBetween,
} from "#modules/llm/workbench/days.ts";
import { formatMs, formatTokens } from "#modules/llm/workbench/format.ts";
import { formatRecordedUsd } from "#modules/llm/trace-cost.ts";
import { Panel } from "#modules/llm/workbench/panel.tsx";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import {
  RANGE_TITLES,
  rangeDays,
  type Filters,
} from "#modules/llm/workbench/search.ts";

const VIEWS = [
  { value: "tokens", label: "Tokens" },
  { value: "latency", label: "Latency" },
] as const;
type View = (typeof VIEWS)[number]["value"];

/** A day without requests used no tokens, so it is a true zero. */
function perDay(
  rows: readonly GroupedDailySpendRow[],
  days: readonly string[],
  read: (row: GroupedDailySpendRow) => number,
): ChartSeries["points"] {
  return days.map(
    (day) =>
      [
        daySeconds(day),
        rows
          .filter((row) => row.day === day)
          .reduce((sum, row) => sum + read(row), 0),
      ] as const,
  );
}

function split(row: GroupedDailySpendRow) {
  return splitPrompt({
    provider: row.group_value ?? "",
    input: row.input_tokens,
    cachedInput: row.cached_input_tokens,
    read: row.cache_read_tokens,
    write: row.cache_write_tokens,
  });
}

/** Rows must be grouped by provider, whose token counts differ in meaning. */
export function tokenMixSeries(
  rows: readonly GroupedDailySpendRow[],
  days: readonly string[],
): ChartSeries[] {
  return [
    {
      name: "From cache",
      points: perDay(rows, days, (row) => split(row).cached),
    },
    {
      name: "Not cached",
      points: perDay(rows, days, (row) => split(row).uncached),
    },
    {
      name: "Written to cache",
      points: perDay(rows, days, (row) => split(row).written),
    },
    { name: "Output", points: perDay(rows, days, (row) => row.output_tokens) },
  ];
}

const MODES = [
  { mode: "api", name: "API" },
  { mode: "subscription", name: "Plan" },
] as const;

/** A day without requests has no latency, so it is a gap. */
export function latencySeries(
  rows: readonly GroupedDailySpendRow[],
  read: (row: GroupedDailySpendRow) => number | null,
): ChartSeries[] {
  return MODES.map(({ mode, name }) => ({
    name,
    points: rows
      .filter((row) => row.billing_mode === mode)
      .toSorted((left, right) => left.day.localeCompare(right.day))
      .flatMap((row) => {
        const value = read(row);
        return value === null ? [] : [[daySeconds(row.day), value] as const];
      }),
  })).filter((series) => series.points.length > 0);
}

function DayChart({
  title,
  series,
  unit,
  stacked = false,
  format,
}: {
  readonly title: string;
  readonly series: readonly ChartSeries[];
  readonly unit: "usd" | "ms" | "tokens";
  readonly stacked?: boolean;
  readonly format: (value: number) => string;
}): React.JSX.Element {
  return (
    <figure>
      <figcaption>{title}</figcaption>
      {series.every(({ points }) => points.length === 0) ? (
        <State kind="empty">Nothing recorded in this slice.</State>
      ) : (
        <UplotChart
          series={series}
          unit={unit}
          mode={stacked ? "stacked-area" : "line"}
          height={150}
          label={`${title} per UTC day`}
          syncKey={DAILY_CHART_SYNC}
          timeZone="UTC"
          daily
          formatLegendValue={format}
        />
      )}
    </figure>
  );
}

function TokenCharts({
  filters,
}: {
  readonly filters: Filters;
}): React.JSX.Element {
  const daily = useQuery(groupedDailySpendQuery(filters, "provider"));
  const { data } = daily;
  const series = useMemo(() => {
    const { since, until } = rangeDays(filters.range);
    const days = daysBetween(since, until);
    const rows = data ?? [];
    return {
      tokens: tokenMixSeries(rows, days),
      savings: MODES.map(({ mode, name }) => ({
        name,
        points: perDay(
          rows.filter((row) => row.billing_mode === mode),
          days,
          (row) => row.cache_savings_usd,
        ),
      })),
    };
  }, [data, filters.range]);
  return (
    <ReportBlock query={daily} label="Daily tokens">
      {() => (
        <div className="llm-charts">
          <DayChart
            title="Tokens"
            series={series.tokens}
            unit="tokens"
            stacked
            format={formatTokens}
          />
          <DayChart
            title="Saved by prompt caching, at list price"
            series={series.savings}
            unit="usd"
            format={formatRecordedUsd}
          />
        </div>
      )}
    </ReportBlock>
  );
}

const readDuration = (row: GroupedDailySpendRow) => row.duration_ms_p95;
const readFirstToken = (row: GroupedDailySpendRow) => row.ttft_ms_p95;

function LatencyCharts({
  filters,
}: {
  readonly filters: Filters;
}): React.JSX.Element {
  const daily = useQuery(groupedDailySpendQuery(filters, "billing_mode"));
  const { data } = daily;
  const series = useMemo(
    () => ({
      duration: latencySeries(data ?? [], readDuration),
      firstToken: latencySeries(data ?? [], readFirstToken),
    }),
    [data],
  );
  return (
    <ReportBlock query={daily} label="Daily latency">
      {() => (
        <div className="llm-charts">
          <DayChart
            title="p95 duration"
            series={series.duration}
            unit="ms"
            format={formatMs}
          />
          <DayChart
            title="p95 time to first token"
            series={series.firstToken}
            unit="ms"
            format={formatMs}
          />
        </div>
      )}
    </ReportBlock>
  );
}

export function UsageCadence({
  filters,
}: {
  readonly filters: Filters;
}): React.JSX.Element {
  const [view, setView] = useState<View>("tokens");
  const daily = { ...filters, range: dailyRange(filters.range) };
  return (
    <Panel
      title="Use per day"
      note={`${RANGE_TITLES[daily.range]}, UTC days`}
      actions={
        <Tabs label="Chart" options={VIEWS} value={view} onChange={setView} />
      }
    >
      {view === "tokens" ? (
        <TokenCharts filters={daily} />
      ) : (
        <LatencyCharts filters={daily} />
      )}
    </Panel>
  );
}
