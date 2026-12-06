import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import {
  DataTable,
  Field,
  Section,
  Select,
  State,
  type DataTableColumn,
  type PickerOption,
} from "@shepherdjerred/console-ui";
import {
  TrendIntervalSchema,
  type TrendInterval,
  type TrendMath,
} from "#shared/contract.ts";
import { SiteFilterField } from "#client/components/filters.tsx";
import { UplotChart } from "#client/components/uplot-chart.tsx";
import { formatInteger } from "#client/format.ts";
import {
  ExploreQueryError,
  ExploreStaleBanner,
  type ExplorePanelProps,
} from "#client/pages/explore-shared.tsx";
import { useTRPC } from "#client/trpc.ts";

const ExploreMathSchema = z.enum([
  "total",
  "dau",
  "wau",
  "unique_sessions",
  "unique_guilds",
]);
type ExploreMathOption = z.infer<typeof ExploreMathSchema>;

const INTERVAL_OPTIONS: readonly PickerOption[] = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "hour", label: "Hour" },
];

const MATH_OPTIONS: readonly PickerOption[] = [
  { value: "total", label: "Total events" },
  { value: "dau", label: "Unique visitors (DAU)" },
  { value: "wau", label: "Weekly unique (WAU)" },
  { value: "unique_sessions", label: "Unique sessions" },
  { value: "unique_guilds", label: "Unique guilds" },
];

const BREAKDOWN_OPTIONS: readonly PickerOption[] = [
  { value: "", label: "None" },
  { value: "site_key", label: "Site" },
  { value: "pathname", label: "Pathname" },
  { value: "referrer_domain", label: "Referrer domain" },
  { value: "country_code", label: "Country" },
  { value: "browser", label: "Browser" },
  { value: "device_type", label: "Device type" },
  { value: "utm_source", label: "UTM source" },
  { value: "utm_campaign", label: "UTM campaign" },
];

type TrendRow = {
  readonly key: string;
  readonly label: string;
  readonly breakdownValue: string;
  readonly total: number;
  readonly latest: number;
  readonly peak: number;
};

const TREND_COLUMNS: readonly DataTableColumn<TrendRow>[] = [
  {
    key: "label",
    header: "Series",
    isRowHeader: true,
    fill: true,
    render: (row) => <span className="ui-mono">{row.label}</span>,
    sortValue: (row) => row.label,
  },
  {
    key: "breakdownValue",
    header: "Breakdown",
    render: (row) => <span className="ui-mono">{row.breakdownValue}</span>,
    sortValue: (row) => row.breakdownValue,
  },
  {
    key: "total",
    header: "Total",
    align: "right",
    render: (row) => (
      <span className="ui-mono">{formatInteger(row.total)}</span>
    ),
    sortValue: (row) => row.total,
  },
  {
    key: "latest",
    header: "Latest bucket",
    align: "right",
    render: (row) => (
      <span className="ui-mono">{formatInteger(row.latest)}</span>
    ),
    sortValue: (row) => row.latest,
  },
  {
    key: "peak",
    header: "Peak bucket",
    align: "right",
    render: (row) => <span className="ui-mono">{formatInteger(row.peak)}</span>,
    sortValue: (row) => row.peak,
  },
];

export function ExploreTrendsPanel({
  days,
  siteKey,
  eventOptions,
  siteOptions,
  onSiteChange,
}: ExplorePanelProps): React.JSX.Element {
  const trpc = useTRPC();
  const [selectedEvent, setSelectedEvent] = useState<string>("$pageview");
  const [interval, setInterval] = useState<TrendInterval>("day");
  const [mathOption, setMathOption] = useState<ExploreMathOption>("total");
  const [breakdown, setBreakdown] = useState<string>("");

  const effectiveInterval: TrendInterval =
    mathOption === "wau" ? "week" : interval;
  const effectiveMath: TrendMath = mathOption === "wau" ? "dau" : mathOption;

  const query = useQuery(
    trpc.trends.queryOptions({
      days,
      siteKey,
      stage: "prod",
      interval: effectiveInterval,
      timezone: "UTC",
      breakdown: breakdown === "" ? undefined : breakdown,
      filters: [],
      series: [
        {
          event: selectedEvent === "__all__" ? null : selectedEvent,
          label: selectedEvent === "__all__" ? "All events" : selectedEvent,
          math: effectiveMath,
          filters: [],
        },
      ],
    }),
  );

  const summaryRows = useMemo<TrendRow[]>(
    () =>
      (query.data?.series ?? []).map((series, index) => ({
        key: `${series.label}-${String(index)}`,
        label: series.label,
        breakdownValue: series.breakdownValue ?? "(all)",
        total: series.total,
        latest: series.values.at(-1) ?? 0,
        peak: series.values.reduce((max, n) => Math.max(max, n), 0),
      })),
    [query.data?.series],
  );

  const trendEventOptions = useMemo<PickerOption[]>(
    () => [{ value: "__all__", label: "All events" }, ...eventOptions],
    [eventOptions],
  );

  return (
    <>
      <div className="an-toolbar-grid">
        <Field label="Event">
          {({ id }) => (
            <Select
              id={id}
              label="Event"
              value={selectedEvent}
              options={trendEventOptions}
              onValueChange={setSelectedEvent}
            />
          )}
        </Field>
        <SiteFilterField
          siteKey={siteKey}
          options={siteOptions}
          onSiteChange={onSiteChange}
        />
        <Field label="Math">
          {({ id }) => (
            <Select
              id={id}
              label="Math"
              value={mathOption}
              options={MATH_OPTIONS}
              onValueChange={(next) => {
                const parsed = ExploreMathSchema.safeParse(next);
                if (parsed.success) setMathOption(parsed.data);
              }}
            />
          )}
        </Field>
        <Field label="Interval">
          {({ id }) => (
            <Select
              id={id}
              label="Interval"
              value={effectiveInterval}
              disabled={mathOption === "wau"}
              options={INTERVAL_OPTIONS}
              onValueChange={(next) => {
                const parsed = TrendIntervalSchema.safeParse(next);
                if (parsed.success) setInterval(parsed.data);
              }}
            />
          )}
        </Field>
        <Field label="Breakdown">
          {({ id }) => (
            <Select
              id={id}
              label="Breakdown"
              value={breakdown}
              options={BREAKDOWN_OPTIONS}
              onValueChange={setBreakdown}
            />
          )}
        </Field>
      </div>

      {query.isError && query.data !== undefined ? (
        <ExploreStaleBanner
          prefix="Showing previous trend results"
          error={query.error}
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : null}

      {query.isPending ? (
        <State kind="loading">Running trend query…</State>
      ) : query.data === undefined ? (
        <ExploreQueryError
          error={query.error}
          fallback="Trend query failed."
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : (
        <>
          <Section
            title="Trend Chart"
            count={`${String(query.data.series.length)} series`}
          >
            <UplotChart
              buckets={query.data.buckets}
              series={query.data.series.map((s) => ({
                label: s.label,
                values: s.values,
              }))}
              display={breakdown === "" ? "line" : "stacked_bar"}
              label={`Trend chart for ${selectedEvent}`}
            />
          </Section>

          <Section title="Series Breakdown" count={summaryRows.length}>
            <DataTable
              caption="Trend breakdown"
              hideCaption
              rows={summaryRows}
              rowKey={(row) => row.key}
              columns={TREND_COLUMNS}
              defaultSort={{ key: "total", direction: "descending" }}
              exportFilename="analytics-trends"
            />
          </Section>
        </>
      )}
    </>
  );
}
