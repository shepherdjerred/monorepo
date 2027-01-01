/** Per UTC day: what no credit covered, and the ledger beside the bills. */
import { State } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { UplotChart, type ChartSeries } from "#client/charts/uplot-chart.tsx";
import { providerTitle } from "#modules/llm/presentation.ts";
import { financeDailyQuery } from "#modules/llm/reports/api.ts";
import type { FinanceDay } from "#modules/llm/reports/schema.ts";
import { formatRecordedUsd } from "#modules/llm/trace-cost.ts";
import {
  DAILY_CHART_SYNC,
  dailyRange,
  daySeconds,
  daysBetween,
} from "#modules/llm/workbench/days.ts";
import {
  includesProvider,
  providerScope,
  type Providers,
} from "#modules/llm/workbench/finance.ts";
import { Panel } from "#modules/llm/workbench/panel.tsx";
import {
  providerColor,
  providerRank,
} from "#modules/llm/workbench/providers.ts";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import {
  RANGE_TITLES,
  rangeDays,
  type Range,
} from "#modules/llm/workbench/search.ts";

/** A day without a row had no use and no bill, so it is a true zero. */
export function dailyCashSeries(
  rows: readonly FinanceDay[],
  days: readonly string[],
): ChartSeries[] {
  return [...new Set(rows.map((row) => row.provider))]
    .toSorted((left, right) => providerRank(left) - providerRank(right))
    .map((provider) => ({
      name: providerTitle(provider),
      color: providerColor(provider),
      points: days.map((day) => {
        const own = rows.find(
          (row) => row.day === day && row.provider === provider,
        );
        return [daySeconds(day), own?.net_cash_api_usd ?? 0] as const;
      }),
    }));
}

/** A day that some provider has not billed yet has no total: a gap. */
export function billedSeries(
  rows: readonly FinanceDay[],
  days: readonly string[],
): ChartSeries[] {
  const daily = days.map((day) => rows.filter((row) => row.day === day));
  return [
    {
      name: "Gateway recorded",
      points: daily.map((own, index) => [
        daySeconds(days[index] ?? ""),
        own.reduce((sum, row) => sum + row.gateway_api_usd, 0),
      ]),
    },
    {
      name: "Provider billed",
      points: daily.flatMap((own, index) =>
        own.some((row) => row.provider_billed_usd === null)
          ? []
          : [
              [
                daySeconds(days[index] ?? ""),
                own.reduce(
                  (sum, row) => sum + (row.provider_billed_usd ?? 0),
                  0,
                ),
              ] as const,
            ],
      ),
    },
  ];
}

function Charts({
  rows,
  range,
}: {
  readonly rows: readonly FinanceDay[];
  readonly range: Range;
}): React.JSX.Element {
  const charts = useMemo(() => {
    const { since, until } = rangeDays(range);
    const days = daysBetween(since, until);
    return [
      { title: "Est. uncovered", series: dailyCashSeries(rows, days) },
      { title: "Recorded and billed", series: billedSeries(rows, days) },
    ];
  }, [rows, range]);
  return (
    <div className="llm-charts">
      {charts.map(({ title, series }) => (
        <figure key={title}>
          <figcaption>{title}</figcaption>
          <UplotChart
            series={series}
            unit="usd"
            mode="line"
            height={150}
            label={`${title} per UTC day`}
            syncKey={DAILY_CHART_SYNC}
            timeZone="UTC"
            daily
            formatLegendValue={formatRecordedUsd}
          />
        </figure>
      ))}
    </div>
  );
}

export function CashCadence({
  range: chosen,
  providers,
}: {
  readonly range: Range;
  readonly providers: Providers;
}): React.JSX.Element {
  const range = dailyRange(chosen);
  const daily = useQuery(financeDailyQuery(range));
  return (
    <Panel
      title="Estimated uncovered usage per day"
      note={`${RANGE_TITLES[range]}, UTC days, ${providerScope(providers)}`}
    >
      <ReportBlock query={daily} label="Daily uncovered">
        {(all) => {
          const rows = all.filter((row) =>
            includesProvider(providers, row.provider),
          );
          return rows.length === 0 ? (
            <State kind="empty">No API use or bills in these days.</State>
          ) : (
            <Charts rows={rows} range={range} />
          );
        }}
      </ReportBlock>
    </Panel>
  );
}
