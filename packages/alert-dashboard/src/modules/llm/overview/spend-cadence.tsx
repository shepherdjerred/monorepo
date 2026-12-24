import { Temporal } from "@js-temporal/polyfill";
import { RouterLink } from "@shepherdjerred/console-client";
import { State } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { UplotChart, type ChartSeries } from "#client/charts/uplot-chart.tsx";
import { formatInt, providerTitle } from "#modules/llm/presentation.ts";
import { groupedDailySpendQuery } from "#modules/llm/reports/api.ts";
import type { GroupedDailySpendRow } from "#modules/llm/reports/schema.ts";
import type { BillingMode } from "#modules/llm/schema.ts";
import { formatRecordedUsd } from "#modules/llm/trace-cost.ts";
import { Panel } from "#modules/llm/workbench/panel.tsx";
import {
  providerColor,
  providerRank,
} from "#modules/llm/workbench/providers.ts";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import {
  RANGE_TITLES,
  rangeDays,
  type Filters,
  type Range,
} from "#modules/llm/workbench/search.ts";

/** Totals are per UTC day, so an hour or a day would be one or two points. */
function chartRange(range: Range): Range {
  return range === "1h" || range === "24h" ? "7d" : range;
}

function daysBetween(since: string, until: string): readonly string[] {
  const days: string[] = [];
  let day = Temporal.PlainDate.from(since);
  const last = Temporal.PlainDate.from(until);
  while (Temporal.PlainDate.compare(day, last) <= 0) {
    days.push(day.toString());
    day = day.add({ days: 1 });
  }
  return days;
}

/**
 * One series per provider in the fixed order. A day without requests is a true
 * zero; a day whose requests are all unpriced is a gap.
 */
export function dailyCostSeries(
  rows: readonly GroupedDailySpendRow[],
  mode: BillingMode,
  days: readonly string[],
): ChartSeries[] {
  const own = rows.filter((row) => row.billing_mode === mode);
  const providers = [
    ...new Set(own.map((row) => row.group_value ?? "unknown")),
  ];
  return providers
    .toSorted(
      (left, right) =>
        providerRank(left) - providerRank(right) || left.localeCompare(right),
    )
    .map((provider) => ({
      name: providerTitle(provider),
      color: providerColor(provider),
      points: days.flatMap((day) => {
        const row = own.find(
          (entry) =>
            entry.day === day && (entry.group_value ?? "unknown") === provider,
        );
        if (
          row !== undefined &&
          row.unpriced_request_count > 0 &&
          row.unpriced_request_count >= row.request_count
        ) {
          return [];
        }
        const seconds =
          Temporal.PlainDate.from(day).toZonedDateTime("UTC")
            .epochMilliseconds / 1000;
        const cost =
          mode === "api" ? row?.api_cost_usd : row?.subscription_equivalent_usd;
        return [[seconds, cost ?? 0] as const];
      }),
    }));
}

const CHARTS = [
  { mode: "api", title: "API cost" },
  { mode: "subscription", title: "Plan use at API prices" },
] as const;

function Charts({
  rows,
  range,
}: {
  readonly rows: readonly GroupedDailySpendRow[];
  readonly range: Range;
}): React.JSX.Element {
  const series = useMemo(() => {
    const { since, until } = rangeDays(range);
    const days = daysBetween(since, until);
    return CHARTS.map((chart) => ({
      ...chart,
      series: dailyCostSeries(rows, chart.mode, days),
      unpriced: rows
        .filter((row) => row.billing_mode === chart.mode)
        .reduce((sum, row) => sum + row.unpriced_request_count, 0),
    }));
  }, [rows, range]);
  return (
    <div className="llm-charts">
      {series.map((chart) => (
        <figure key={chart.mode}>
          <figcaption>
            {chart.title}
            {chart.unpriced === 0 ? null : (
              <small>{`${formatInt(chart.unpriced)} unpriced requests left out`}</small>
            )}
          </figcaption>
          {chart.series.length === 0 ? (
            <State kind="empty">No requests in this slice.</State>
          ) : (
            <UplotChart
              series={chart.series}
              unit="usd"
              mode="stacked-area"
              height={150}
              label={`${chart.title} per UTC day, by provider`}
              syncKey="llm-overview"
              timeZone="UTC"
              daily
              formatLegendValue={formatRecordedUsd}
            />
          )}
        </figure>
      ))}
    </div>
  );
}

export function SpendCadence({
  filters,
}: {
  readonly filters: Filters;
}): React.JSX.Element {
  const range = chartRange(filters.range);
  const daily = useQuery(
    groupedDailySpendQuery({ ...filters, range }, "provider"),
  );
  return (
    <Panel
      title="Spend per day"
      note={`${RANGE_TITLES[range]}, by provider, UTC days`}
      actions={<RouterLink href="/llm/spend">Spend</RouterLink>}
    >
      <ReportBlock query={daily} label="Daily spend">
        {(rows) => <Charts rows={rows} range={range} />}
      </ReportBlock>
    </Panel>
  );
}
