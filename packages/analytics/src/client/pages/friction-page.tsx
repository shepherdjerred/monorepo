import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCwIcon } from "lucide-react";
import {
  Banner,
  Button,
  DataTable,
  FigureStrip,
  HeaderBar,
  Section,
  Select,
  State,
  Tabs,
  type Figure,
} from "@shepherdjerred/console-ui";
import { useSearchUpdate } from "@shepherdjerred/console-client";
import { useSiteOptions } from "#client/components/filters.tsx";
import { formatInteger, rateInp, rateLcp } from "#client/format.ts";
import {
  ENGAGEMENT_COLUMNS,
  HOTSPOT_COLUMNS,
  VITAL_COLUMNS,
  aggregateLowEngagement,
  type SlowSiteRow,
} from "#client/pages/friction-tables.tsx";
import { errorMessage, useTRPC } from "#client/trpc.ts";

const DAY_TABS = [
  { value: "7", label: "7d" },
  { value: "30", label: "30d" },
] as const;

export function FrictionPage({
  days,
  siteKey,
}: {
  readonly days: 7 | 30;
  readonly siteKey: string | undefined;
}): React.JSX.Element {
  const trpc = useTRPC();
  const updateSearch = useSearchUpdate();
  const windowValue: "7" | "30" = days === 30 ? "30" : "7";

  const friction = useQuery(
    trpc.friction.queryOptions({
      days,
      siteKey,
      stage: "prod",
      limit: 100,
    }),
  );
  const overview = useQuery(
    trpc.overview.queryOptions({ days, stage: "prod" }),
  );
  const pageleaves = useQuery(
    trpc.liveEvents.queryOptions({
      siteKey,
      event: "$pageleave",
      stage: "prod",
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

  const figures = useMemo<Figure[]>(() => {
    const totals = friction.data?.totals;
    if (totals === undefined) return [];
    return [
      {
        label: `Rageclicks (${String(days)}d)`,
        value: formatInteger(totals.rageclicks),
        severity: totals.rageclicks > 0 ? "error" : "ok",
      },
      {
        label: `Dead Clicks (${String(days)}d)`,
        value: formatInteger(totals.deadClicks),
        severity: totals.deadClicks > 0 ? "warning" : "ok",
      },
      {
        label: "Affected Sessions",
        value: formatInteger(totals.affectedSessions),
      },
      {
        label: "Slow Vital Sites",
        value: formatInteger(degradedVitalsCount),
        severity: degradedVitalsCount > 0 ? "warning" : "ok",
      },
    ];
  }, [days, degradedVitalsCount, friction.data?.totals]);

  const handleRefresh = (): void => {
    void friction.refetch();
    void overview.refetch();
    void pageleaves.refetch();
  };

  return (
    <main id="main" className="an-main">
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
                updateSearch({ siteKey: next === "" ? undefined : next });
              }}
            />
            <Button onClick={handleRefresh}>
              <RefreshCwIcon aria-hidden="true" />
              Refresh
            </Button>
          </div>
        }
      />

      {friction.isError && friction.data !== undefined ? (
        <Banner
          severity="warning"
          role="status"
          actions={<Button onClick={handleRefresh}>Retry</Button>}
        >
          Showing cached friction report:{" "}
          {errorMessage(friction.error, "Unable to refresh.")}
        </Banner>
      ) : null}

      {friction.isPending ? (
        <State kind="loading">Loading UX friction hotspots…</State>
      ) : friction.data === undefined ? (
        <State
          kind="error"
          action={<Button onClick={handleRefresh}>Retry</Button>}
        >
          {errorMessage(friction.error, "Failed to load UX friction data.")}
        </State>
      ) : (
        <>
          <FigureStrip figures={figures} label="UX friction summary" />

          <Section
            title="Rageclick & Dead-Click Hotspots"
            count={friction.data.hotspots.length}
          >
            <DataTable
              caption="UX friction hotspots"
              hideCaption
              rows={friction.data.hotspots}
              rowKey={(row) => `${row.siteKey}:${row.pathname}:${row.selector}`}
              columns={HOTSPOT_COLUMNS}
              defaultSort={{ key: "totalFriction", direction: "descending" }}
              searchText={(row) =>
                `${row.siteKey} ${row.pathname} ${row.selector}`
              }
              searchPlaceholder="Filter hotspots…"
              exportFilename={`analytics-friction-${String(days)}d`}
              emptyMessage="No rageclicks or dead clicks recorded in this window."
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
                emptyMessage="No Web Vitals samples recorded in this window."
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
                emptyMessage="No $pageleave engagement samples in this window."
              />
            </Section>
          </div>
        </>
      )}
    </main>
  );
}
