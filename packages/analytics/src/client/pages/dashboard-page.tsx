import { useQuery } from "@tanstack/react-query";
import { RefreshCwIcon } from "lucide-react";
import {
  Banner,
  Button,
  FigureStrip,
  HeaderBar,
  RelativeTime,
  Section,
  Select,
  State,
  Tabs,
  type Figure,
} from "@shepherdjerred/console-ui";
import { useSearchUpdate } from "@shepherdjerred/console-client";
import { useSiteOptions } from "#client/components/filters.tsx";
import { UplotChart } from "#client/components/uplot-chart.tsx";
import {
  DynamicResultTable,
  FunnelViz,
  RetentionMatrix,
} from "#client/components/visuals.tsx";
import {
  formatCompact,
  formatMs,
  formatRatePercent,
  formatUsd,
} from "#client/format.ts";
import { errorMessage, useTRPC } from "#client/trpc.ts";
import {
  BUILTIN_DASHBOARD_MAP,
  type DashboardId,
  type DashboardTile,
} from "#shared/dashboards.ts";

const DASHBOARD_WINDOWS = [
  { value: "7", label: "7d" },
  { value: "30", label: "30d" },
  { value: "90", label: "90d" },
] as const;

function formatStatValue(value: number, unit: string | undefined): string {
  if (unit === "USD" || unit === "usd") return formatUsd(value);
  if (unit === "%") return formatRatePercent(value);
  if (unit === "ms") return formatMs(value);
  const formatted = formatCompact(value);
  return unit === undefined || unit === "" ? formatted : `${formatted} ${unit}`;
}

function DashboardTileView({
  tile,
  dashboardId,
}: {
  readonly tile: DashboardTile;
  readonly dashboardId: DashboardId;
}): React.JSX.Element {
  switch (tile.kind) {
    case "stat": {
      const figures: Figure[] = tile.items.map((item) => ({
        label: item.label,
        value: formatStatValue(item.value, item.unit),
      }));
      return (
        <Section title={tile.title}>
          <p className="an-section-desc">{tile.description}</p>
          <FigureStrip figures={figures} label={tile.title} layout="wrap" />
        </Section>
      );
    }
    case "trend": {
      return (
        <Section title={tile.title} count={tile.data.interval}>
          <p className="an-section-desc">{tile.description}</p>
          <UplotChart
            buckets={tile.data.buckets}
            series={tile.data.series.map((s) => ({
              label: s.label,
              values: s.values,
            }))}
            display={tile.display}
            label={tile.title}
          />
        </Section>
      );
    }
    case "funnel": {
      return (
        <Section
          title={tile.title}
          count={`${String(tile.data.steps.length)} steps`}
        >
          <p className="an-section-desc">{tile.description}</p>
          <FunnelViz data={tile.data} />
        </Section>
      );
    }
    case "retention": {
      return (
        <Section title={tile.title} count={tile.data.period}>
          <p className="an-section-desc">{tile.description}</p>
          <RetentionMatrix data={tile.data} />
        </Section>
      );
    }
    case "table": {
      return (
        <Section title={tile.title} count={tile.rows.length}>
          <p className="an-section-desc">{tile.description}</p>
          <DynamicResultTable
            caption={tile.title}
            columns={tile.columns}
            rows={tile.rows}
            exportFilename={`${dashboardId}-${tile.id}`}
            emptyMessage={tile.emptyMessage ?? "No rows in this time window."}
          />
        </Section>
      );
    }
  }
}

export function DashboardPage({
  dashboardId,
  days,
  siteKey,
}: {
  readonly dashboardId: DashboardId;
  readonly days: 7 | 30 | 90;
  readonly siteKey: string | undefined;
}): React.JSX.Element {
  const trpc = useTRPC();
  const updateSearch = useSearchUpdate();
  const meta = BUILTIN_DASHBOARD_MAP[dashboardId];
  const windowValue: "7" | "30" | "90" =
    days === 7 ? "7" : days === 90 ? "90" : "30";

  const dashboard = useQuery(
    trpc.dashboard.queryOptions({
      id: dashboardId,
      days,
      siteKey,
      stage: "prod",
    }),
  );
  const siteOptions = useSiteOptions();

  const showSiteFilter =
    dashboardId === "website-metrics" || dashboardId === "paid-acquisition";

  return (
    <main id="main" className="an-main">
      <HeaderBar
        title={meta.name}
        titleId="main-heading"
        tabs={
          <Tabs
            label="Dashboard window"
            options={DASHBOARD_WINDOWS}
            value={windowValue}
            onChange={(next) => {
              updateSearch({ days: next });
            }}
          />
        }
        meta={
          dashboard.data === undefined ? undefined : (
            <>
              Updated <RelativeTime value={dashboard.data.generatedAt} />
            </>
          )
        }
        actions={
          <div className="an-header-controls">
            {showSiteFilter ? (
              <Select
                label="Filter by site"
                value={siteKey ?? ""}
                options={siteOptions}
                onValueChange={(next) => {
                  updateSearch({ siteKey: next === "" ? undefined : next });
                }}
              />
            ) : null}
            <Button
              onClick={() => {
                void dashboard.refetch();
              }}
            >
              <RefreshCwIcon aria-hidden="true" />
              Refresh
            </Button>
          </div>
        }
      />

      {dashboard.isError && dashboard.data !== undefined ? (
        <Banner
          severity="warning"
          role="status"
          actions={
            <Button
              onClick={() => {
                void dashboard.refetch();
              }}
            >
              Retry
            </Button>
          }
        >
          Showing cached dashboard. Refresh failed:{" "}
          {errorMessage(dashboard.error, "Unable to refresh dashboard.")}
        </Banner>
      ) : null}

      {dashboard.data?.notice === undefined ? null : (
        <Banner severity="warning" role="status">
          {dashboard.data.notice}
        </Banner>
      )}

      {dashboard.isPending ? (
        <State kind="loading">Loading {meta.name}…</State>
      ) : dashboard.data === undefined ? (
        <State
          kind="error"
          action={
            <Button
              onClick={() => {
                void dashboard.refetch();
              }}
            >
              Retry
            </Button>
          }
        >
          {errorMessage(dashboard.error, `Failed to load ${meta.name}.`)}
        </State>
      ) : dashboard.data.tiles.length === 0 ? (
        <State kind="empty">This dashboard has no tiles for this window.</State>
      ) : (
        dashboard.data.tiles.map((tile) => (
          <DashboardTileView
            key={tile.id}
            tile={tile}
            dashboardId={dashboardId}
          />
        ))
      )}
    </main>
  );
}
