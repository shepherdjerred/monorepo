import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCwIcon } from "lucide-react";
import {
  Button,
  DataTable,
  FigureStrip,
  HeaderBar,
  Section,
  Select,
  Tabs,
  type Figure,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { useSearchUpdate } from "@shepherdjerred/console-client";
import { STAGE_OPTIONS, useSiteOptions } from "#client/components/filters.tsx";
import { LoadedRegion } from "#client/components/query-region.tsx";
import { formatInteger, rateInp, rateLcp } from "#client/format.ts";
import {
  ENGAGEMENT_COLUMNS,
  HOTSPOT_COLUMNS,
  VITAL_COLUMNS,
  aggregateLowEngagement,
  type SlowSiteRow,
} from "#client/pages/friction-tables.tsx";
import { useTRPC } from "#client/trpc.ts";
import type { FrictionOutput, StageFilter } from "#shared/contract.ts";

const DAY_TABS = [
  { value: "7", label: "7d" },
  { value: "30", label: "30d" },
] as const;

function stageLabel(stage: StageFilter): string {
  return stage === "all" ? "any stage" : stage;
}

function frictionFigures(input: {
  readonly totals: FrictionOutput["totals"] | undefined;
  readonly days: number;
  readonly siteKey: string | undefined;
  readonly stage: StageFilter;
  readonly degradedVitalsCount: number;
}): Figure[] {
  const { totals, degradedVitalsCount } = input;
  if (totals === undefined) return [];
  // One site may have no traffic in one stage, so zero there isn't healthy.
  const quiet: Pick<Figure, "severity"> =
    input.siteKey === undefined || input.stage === "all"
      ? { severity: "ok" }
      : {};
  const scope = `${String(input.days)}d, ${stageLabel(input.stage)}`;
  return [
    {
      label: `Rageclicks (${scope})`,
      value: formatInteger(totals.rageclicks),
      ...(totals.rageclicks > 0 ? { severity: "error" } : quiet),
    },
    {
      label: `Dead Clicks (${scope})`,
      value: formatInteger(totals.deadClicks),
      ...(totals.deadClicks > 0 ? { severity: "warning" } : quiet),
    },
    {
      label: "Affected Sessions",
      value: formatInteger(totals.affectedSessions),
    },
    {
      label: "Slow Vital Sites",
      value: formatInteger(degradedVitalsCount),
      ...(degradedVitalsCount > 0 ? { severity: "warning" } : quiet),
    },
  ];
}

export function FrictionPage({
  days,
  siteKey,
  stage,
}: {
  readonly days: 7 | 30;
  readonly siteKey: string | undefined;
  readonly stage: StageFilter;
}): React.JSX.Element {
  const trpc = useTRPC();
  const updateSearch = useSearchUpdate();
  const windowValue: "7" | "30" = days === 30 ? "30" : "7";
  const stageName = stageLabel(stage);

  const friction = useQuery(
    trpc.friction.queryOptions({
      days,
      siteKey,
      stage,
      limit: 100,
    }),
  );
  const overview = useQuery(trpc.overview.queryOptions({ days, stage }));
  const pageleaves = useQuery(
    trpc.liveEvents.queryOptions({
      siteKey,
      event: "$pageleave",
      stage,
      limit: 100,
    }),
  );
  const siteOptions = useSiteOptions();

  const slowSites = useMemo<SlowSiteRow[]>(
    () =>
      (overview.data?.sites ?? [])
        .filter((s) => siteKey === undefined || s.siteKey === siteKey)
        .filter(
          (s) =>
            s.p75LcpMs !== null || s.p75InpMs !== null || s.p75Cls !== null,
        )
        .map((s) => ({
          siteKey: s.siteKey,
          hostname: s.hostname,
          p75LcpMs: s.p75LcpMs,
          p75InpMs: s.p75InpMs,
          p75Cls: s.p75Cls,
          pageviewsWindow: s.pageviewsWindow,
        }))
        .sort((a, b) => (b.p75LcpMs ?? -1) - (a.p75LcpMs ?? -1)),
    [overview.data?.sites, siteKey],
  );

  const lowEngagementRows = useMemo(
    () => aggregateLowEngagement(pageleaves.data?.items ?? []),
    [pageleaves.data?.items],
  );

  const degradedVitalsCount = useMemo(
    () =>
      slowSites.filter((s) => {
        const lcpSev = rateLcp(s.p75LcpMs).severity;
        const inpSev = rateInp(s.p75InpMs).severity;
        return (
          lcpSev === "error" ||
          lcpSev === "warning" ||
          inpSev === "error" ||
          inpSev === "warning"
        );
      }).length,
    [slowSites],
  );

  const figures = frictionFigures({
    totals: friction.data?.totals,
    days,
    siteKey,
    stage,
    degradedVitalsCount,
  });

  const handleRefresh = (): void => {
    void friction.refetch();
    void overview.refetch();
    void pageleaves.refetch();
  };

  return (
    <main id="main" className="an-main">
      <title>UX Friction · Analytics</title>
      <HeaderBar
        title="UX Friction & Slow Routes"
        titleId="main-heading"
        tabs={
          <Tabs
            label="Time window"
            options={DAY_TABS}
            value={windowValue}
            onChange={(next) => {
              updateSearch({ days: next });
            }}
          />
        }
        actions={
          <div className="an-header-controls">
            <Select
              label="Filter by site"
              value={siteKey ?? ""}
              options={siteOptions}
              onValueChange={(next) => {
                updateSearch({
                  siteKey: next === "" ? undefined : next,
                  stage: undefined,
                });
              }}
            />
            <Select
              label="Filter by stage"
              value={stage}
              options={STAGE_OPTIONS}
              onValueChange={(next) => {
                updateSearch({ stage: next });
              }}
            />
            <Button onClick={handleRefresh}>
              <RefreshCwIcon aria-hidden="true" />
              Refresh
            </Button>
          </div>
        }
      />

      <LoadedRegion
        state={Loaded.fromQuery(friction)}
        loadingMessage="Loading UX friction hotspots…"
        errorFallback="Failed to load UX friction data."
        stalePrefix="Showing cached friction report"
        onRetry={handleRefresh}
      >
        {(data) => (
          <>
            <FigureStrip figures={figures} label="UX friction summary" />

            <Section
              title="Rageclick & Dead-Click Hotspots"
              count={data.hotspots.length}
            >
              <DataTable
                caption="UX friction hotspots"
                hideCaption
                rows={data.hotspots}
                rowKey={(row) =>
                  `${row.siteKey}:${row.host}:${row.pathname}:${row.selector}`
                }
                columns={HOTSPOT_COLUMNS}
                defaultSort={{ key: "totalFriction", direction: "descending" }}
                searchText={(row) =>
                  `${row.siteKey} ${row.host} ${row.pathname} ${row.selector}`
                }
                searchPlaceholder="Filter hotspots…"
                stack
                keyboardNavigation
                exportFilename={`analytics-friction-${String(days)}d`}
                emptyMessage={`No rageclicks or dead clicks recorded in ${stageName} in this window.`}
              />
            </Section>

            <div className="ui-columns">
              <Section title="Slow Web Vitals Routes" count={slowSites.length}>
                <DataTable
                  caption="Slow Web Vitals"
                  hideCaption
                  rows={slowSites}
                  rowKey={(row) => row.siteKey}
                  columns={VITAL_COLUMNS}
                  stack
                  keyboardNavigation
                  exportFilename={`analytics-slow-vitals-${String(days)}d`}
                  emptyMessage={`No Web Vitals samples recorded in ${stageName} in this window.`}
                />
              </Section>

              <Section
                title="Low Scroll-Depth & Quick-Bounce Pages"
                count={lowEngagementRows.length}
              >
                <DataTable
                  caption="Low scroll-depth and quick-bounce pages"
                  hideCaption
                  rows={lowEngagementRows}
                  rowKey={(row) => row.key}
                  columns={ENGAGEMENT_COLUMNS}
                  initialCap={12}
                  stack
                  keyboardNavigation
                  exportFilename={`analytics-low-engagement-${String(days)}d`}
                  emptyMessage={`No $pageleave engagement samples in ${stageName} in this window.`}
                />
              </Section>
            </div>
          </>
        )}
      </LoadedRegion>
    </main>
  );
}
