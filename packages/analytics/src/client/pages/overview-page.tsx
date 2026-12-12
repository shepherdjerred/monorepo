import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCwIcon } from "lucide-react";
import {
  Banner,
  Button,
  DataTable,
  FigureStrip,
  HeaderBar,
  RelativeTime,
  Section,
  State,
  Tabs,
  type Figure,
} from "@shepherdjerred/console-ui";
import { useSearchUpdate } from "@shepherdjerred/console-client";
import type { AnalyticsFacet } from "@shepherdjerred/ops-model/facets.ts";
import type { OverviewOutput, OverviewSiteRow } from "#shared/contract.ts";
import {
  UplotChart,
  type TrendChartSeries,
} from "#client/components/uplot-chart.tsx";
import { formatCompact, formatMs, rateLcp } from "#client/format.ts";
import { errorMessage, useTRPC } from "#client/trpc.ts";
import {
  ProductFunnelsSection,
  SITE_COLUMNS,
  TopPagesAndReferrers,
  type CombinedSiteRow,
} from "#client/pages/overview-tables.tsx";

const WINDOW_TABS = [
  { value: "7", label: "7d" },
  { value: "30", label: "30d" },
] as const;

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  const left = sorted[mid - 1];
  const right = sorted[mid];
  return left === undefined || right === undefined ? null : (left + right) / 2;
}

function combineSites(
  overviewSites: readonly OverviewSiteRow[],
  facet: AnalyticsFacet | undefined,
): CombinedSiteRow[] {
  const facetByKey = new Map(
    (facet?.sites ?? [])
      .filter((s) => s.siteKey !== null)
      .map((s) => [s.siteKey ?? s.host, s]),
  );
  return overviewSites.map((site) => {
    const f = facetByKey.get(site.siteKey);
    return {
      siteKey: site.siteKey,
      hostname: site.hostname,
      pageviews24h: site.pageviews24h,
      pageviewsWindow: site.pageviewsWindow,
      dau: f?.dau24h ?? site.uniqueVisitors24h,
      wau: f?.wau7d ?? site.uniqueVisitorsWindow,
      p75LcpMs: site.p75LcpMs ?? f?.p75LcpMs ?? null,
      p75InpMs: site.p75InpMs ?? f?.p75InpMs ?? null,
      rageclicks24h: site.rageclicks24h,
      deadClicks24h: site.deadClicks24h,
    };
  });
}

function buildOverviewFigures(
  days: number,
  overview: OverviewOutput,
  facet: AnalyticsFacet | undefined,
  siteRows: readonly CombinedSiteRow[],
): Figure[] {
  const lcpValues = siteRows.flatMap((s) =>
    s.p75LcpMs === null ? [] : [s.p75LcpMs],
  );
  const medianLcp = median(lcpValues);
  const lcpRating = rateLcp(medianLcp);
  const dau = facet?.totalDau24h ?? overview.totals.uniqueVisitors24h;
  const wau = facet?.totalWau7d ?? overview.totals.uniqueVisitorsWindow;
  const activeSites = siteRows.filter((s) => s.pageviewsWindow > 0).length;

  return [
    {
      label: `Events (${String(days)}d)`,
      value: formatCompact(overview.totals.eventsWindow),
      hint: `${formatCompact(overview.totals.events24h)} last 24h`,
    },
    {
      label: `Pageviews (${String(days)}d)`,
      value: formatCompact(overview.totals.pageviewsWindow),
      hint: `${formatCompact(overview.totals.pageviews24h)} last 24h`,
    },
    {
      label: "Unique Visitors",
      value: `${formatCompact(dau)} / ${formatCompact(wau)}`,
      hint: "DAU / WAU",
    },
    {
      label: "Active Sites",
      value: `${String(activeSites)} / ${String(siteRows.length)}`,
      hint: "with traffic in window",
    },
    {
      label: "p75 LCP",
      value: formatMs(medianLcp),
      hint: lcpRating.label,
      severity: lcpRating.severity,
    },
  ];
}

export function OverviewPage({
  days,
}: {
  readonly days: 7 | 30;
}): React.JSX.Element {
  const trpc = useTRPC();
  const updateSearch = useSearchUpdate();
  const windowValue: "7" | "30" = days === 30 ? "30" : "7";

  const overview = useQuery(
    trpc.overview.queryOptions({ days, stage: "prod" }),
  );
  const facet = useQuery(trpc.opsFacet.queryOptions({}));
  const eventTrend = useQuery(
    trpc.trends.queryOptions({
      days,
      stage: "prod",
      interval: "day",
      timezone: "UTC",
      filters: [],
      series: [
        { event: "$pageview", label: "Pageviews", math: "total", filters: [] },
        { event: null, label: "All Events", math: "total", filters: [] },
      ],
    }),
  );

  const siteRows = useMemo(
    () => combineSites(overview.data?.sites ?? [], facet.data),
    [facet.data, overview.data?.sites],
  );

  const chartSeries = useMemo<TrendChartSeries[]>(() => {
    if (eventTrend.data !== undefined && eventTrend.data.series.length > 0) {
      return eventTrend.data.series.map((s) => ({
        label: s.label,
        values: s.values,
      }));
    }
    const buckets = overview.data?.dailyBuckets ?? [];
    if (buckets.length === 0) return [];
    const totals = buckets.map((_, idx) =>
      (overview.data?.sites ?? []).reduce(
        (sum, site) => sum + (site.dailySeries[idx] ?? 0),
        0,
      ),
    );
    return [{ label: "Pageviews", values: totals }];
  }, [eventTrend.data, overview.data]);

  const chartBuckets =
    eventTrend.data !== undefined && eventTrend.data.buckets.length > 0
      ? eventTrend.data.buckets
      : (overview.data?.dailyBuckets ?? []);

  const figures = useMemo(
    () =>
      overview.data === undefined
        ? []
        : buildOverviewFigures(days, overview.data, facet.data, siteRows),
    [days, facet.data, overview.data, siteRows],
  );

  const handleRefresh = (): void => {
    void overview.refetch();
    void facet.refetch();
    void eventTrend.refetch();
  };

  return (
    <main id="main" className="an-main">
      <HeaderBar
        title="Overview"
        titleId="main-heading"
        tabs={
          <Tabs
            label="Time window"
            options={WINDOW_TABS}
            value={windowValue}
            onChange={(next) => {
              updateSearch({ days: next });
            }}
          />
        }
        meta={
          overview.data === undefined ? undefined : (
            <>
              Updated <RelativeTime value={overview.data.generatedAt} />
            </>
          )
        }
        actions={
          <Button onClick={handleRefresh}>
            <RefreshCwIcon aria-hidden="true" />
            Refresh
          </Button>
        }
      />

      {overview.isError && overview.data !== undefined ? (
        <Banner
          severity="warning"
          role="status"
          actions={<Button onClick={handleRefresh}>Retry</Button>}
        >
          Showing last loaded overview. Refresh failed:{" "}
          {errorMessage(overview.error, "Unable to refresh analytics.")}
        </Banner>
      ) : null}

      {overview.isPending ? (
        <State kind="loading">Loading analytics overview…</State>
      ) : overview.data === undefined ? (
        <State
          kind="error"
          action={<Button onClick={handleRefresh}>Retry</Button>}
        >
          {errorMessage(overview.error, "Failed to load analytics overview.")}
        </State>
      ) : (
        <>
          <FigureStrip figures={figures} label="Overview summary" />

          <Section title="Daily Pageviews & Events" count={`${String(days)}d`}>
            <UplotChart
              buckets={chartBuckets}
              series={chartSeries}
              display="line"
              label={`Daily pageviews and events over the last ${String(days)} days`}
            />
          </Section>

          <Section title="Tracked Sites" count={siteRows.length}>
            <DataTable
              caption="Tracked sites"
              hideCaption
              rows={siteRows}
              rowKey={(row) => row.siteKey}
              columns={SITE_COLUMNS}
              defaultSort={{ key: "pageviews24h", direction: "descending" }}
              searchText={(row) => `${row.siteKey} ${row.hostname}`}
              searchPlaceholder="Filter sites…"
              exportFilename={`analytics-sites-${String(days)}d`}
              emptyMessage="No sites configured."
            />
          </Section>

          <TopPagesAndReferrers
            topPages={overview.data.topPages}
            topReferrers={overview.data.topReferrers}
          />

          <ProductFunnelsSection funnels={facet.data?.funnels ?? []} />
        </>
      )}
    </main>
  );
}
