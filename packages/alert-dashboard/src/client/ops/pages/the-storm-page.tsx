import {
  ButtonLink,
  Section,
  Sparkline,
  State,
  StatusGlyph,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { allSignals, rankSignals } from "@shepherdjerred/ops-model/assemble.ts";
import type {
  AnalyticsFacet,
  AnalyticsFunnel,
  AnalyticsSite,
} from "@shepherdjerred/ops-model/facets.ts";
import { worstSeverity } from "@shepherdjerred/ops-model/severity.ts";
import type {
  Metric,
  Signal,
  SnapshotResponse,
} from "@shepherdjerred/ops-model/snapshot.ts";
import { analyticsDashboardUrl } from "@shepherdjerred/ops-model/tool-links.ts";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { RouterLink } from "@shepherdjerred/console-client";

import { SeriesChart } from "#client/charts/series-chart.tsx";
import { useRange } from "#client/charts/use-range.ts";
import {
  facetQuery,
  isSnapshotUnavailable,
  opsKeys,
  snapshotQuery,
} from "#client/ops/ops-api.ts";
import {
  ChangeTimeline,
  ExternalLinkButton,
  MetricStrip,
  PageHeading,
  RangePicker,
  services,
} from "#client/ops/ops-ui.tsx";
import { SignalList } from "#client/ops/signal-list.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";
import { FacetStatus } from "#client/ops/service-views/platform-facet.tsx";
import {
  ChangeListResponseSchema,
  type ChangeView,
  type SeriesRange,
} from "#shared/ops-schema";
import "#styles/product.css";

export const STORM_SERVICE_IDS = [
  "minecraft",
  "storm-brain",
  "storm-forum",
] as const;

const STORM_SERVICE_SET: ReadonlySet<string> = new Set(STORM_SERVICE_IDS);

function stormChangesQuery() {
  return queryOptions({
    queryKey: [...opsKeys.all, "changes", "storm"] as const,
    queryFn: async ({ signal }): Promise<readonly ChangeView[]> => {
      const response = await fetch("/api/v1/ops/changes?limit=50", {
        headers: { accept: "application/json" },
        signal,
      });
      if (!response.ok) {
        throw new Error(`HTTP ${String(response.status)}`);
      }
      const parsed = ChangeListResponseSchema.parse(await response.json());
      return parsed.items.filter(
        (change) =>
          change.service !== undefined && STORM_SERVICE_SET.has(change.service),
      );
    },
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
}

function isStormSite(site: AnalyticsSite): boolean {
  const host = site.host.toLowerCase();
  const key = site.siteKey?.toLowerCase() ?? "";
  return (
    host.includes("ts-mc.net") ||
    host.includes("storm") ||
    key.includes("ts-mc") ||
    key.includes("storm")
  );
}

function isStormFunnel(funnel: AnalyticsFunnel): boolean {
  return (
    funnel.id.toLowerCase().includes("storm") ||
    funnel.name.toLowerCase().includes("storm")
  );
}

export type StormAnalyticsSummary = {
  readonly sites: readonly AnalyticsSite[];
  readonly funnels: readonly AnalyticsFunnel[];
  readonly pageviews24h: number;
  readonly dau24h: number;
  readonly wau7d: number;
  readonly p75LcpMs: number | null;
  readonly dailySeries7d: readonly number[];
};

/** Extracts `ts-mc.net` / Storm analytics from the Analytics facet. */
export function selectStormAnalytics(
  analytics: AnalyticsFacet | null,
): StormAnalyticsSummary | null {
  if (analytics === null) {
    return null;
  }
  const matchedSites = analytics.sites.filter((site) => isStormSite(site));
  const matchedFunnels = analytics.funnels.filter((funnel) =>
    isStormFunnel(funnel),
  );
  if (matchedSites.length === 0 && matchedFunnels.length === 0) {
    return null;
  }
  let maxLcp: number | null = null;
  for (const site of matchedSites) {
    if (site.p75LcpMs !== null) {
      maxLcp =
        maxLcp === null ? site.p75LcpMs : Math.max(maxLcp, site.p75LcpMs);
    }
  }
  return {
    sites: matchedSites,
    funnels: matchedFunnels,
    pageviews24h: matchedSites.reduce((sum, s) => sum + s.pageviews24h, 0),
    dau24h: matchedSites.reduce((sum, s) => sum + s.dau24h, 0),
    wau7d: matchedSites.reduce((sum, s) => sum + s.wau7d, 0),
    p75LcpMs: maxLcp,
    dailySeries7d: matchedSites[0]?.dailySeries7d ?? [],
  };
}

function StormServiceCards({
  signals,
}: {
  readonly signals: readonly Signal[];
}): React.JSX.Element {
  return (
    <ul className="storm-service-grid" aria-label="Storm services">
      {STORM_SERVICE_IDS.map((serviceId) => {
        const service = services.byId(serviceId);
        const own = signals.filter((signal) => signal.service === serviceId);
        const severity = worstSeverity(own.map((signal) => signal.severity));
        return (
          <li key={serviceId}>
            <RouterLink
              className="service-card"
              href={`/services/${serviceId}`}
            >
              <strong>{service?.title ?? serviceId}</strong>
              <StatusGlyph severity={severity} />
              <span className="service-sub">
                {own.length === 0
                  ? "No active signals"
                  : `${String(own.length)} signal${own.length === 1 ? "" : "s"}`}
              </span>
            </RouterLink>
          </li>
        );
      })}
    </ul>
  );
}

function StormAnalyticsPanel({
  analytics,
}: {
  readonly analytics: StormAnalyticsSummary;
}): React.JSX.Element {
  const metrics: readonly Metric[] = [
    {
      id: "storm.pageviews.24h",
      label: "ts-mc.net 24h pageviews",
      value: analytics.pageviews24h,
      unit: "count",
      severity: "ok",
      source: "analytics",
    },
    {
      id: "storm.dau.24h",
      label: "ts-mc.net 24h DAU",
      value: analytics.dau24h,
      unit: "count",
      severity: "ok",
      source: "analytics",
    },
    {
      id: "storm.wau.7d",
      label: "ts-mc.net 7d WAU",
      value: analytics.wau7d,
      unit: "count",
      severity: "ok",
      source: "analytics",
    },
    {
      id: "storm.lcp.p75",
      label: "ts-mc.net p75 LCP",
      value: analytics.p75LcpMs,
      unit: "ms",
      severity:
        analytics.p75LcpMs !== null && analytics.p75LcpMs > 2500
          ? "warning"
          : "ok",
      source: "analytics",
    },
  ];
  const primaryFunnel = analytics.funnels[0];
  const entry = primaryFunnel?.steps[0]?.count7d ?? 0;
  const finalStep = primaryFunnel?.steps.at(-1);

  return (
    <section
      className="storm-analytics-panel"
      aria-labelledby="storm-web-heading"
    >
      <div className="storm-analytics-head">
        <h2 id="storm-web-heading">ts-mc.net community traffic</h2>
        {analytics.dailySeries7d.length === 0 ? null : (
          <div className="product-trend-cell">
            <span className="product-note">7d pageviews</span>
            <Sparkline
              values={analytics.dailySeries7d}
              width={96}
              height={24}
              severity="ok"
            />
          </div>
        )}
      </div>
      <MetricStrip metrics={metrics} />
      {primaryFunnel === undefined || finalStep === undefined ? null : (
        <p className="product-note">
          <strong>{primaryFunnel.name}:</strong>{" "}
          {`${String(finalStep.count7d)} of ${String(entry)} 7d visitors reached "${finalStep.label}" (${entry > 0 ? String(Math.round((finalStep.count7d / entry) * 100)) : "0"}%).`}
        </p>
      )}
    </section>
  );
}

export function TheStormPageView({
  range,
  onRangeChange,
  snapshot,
  analytics,
  changes,
}: {
  readonly range: SeriesRange;
  readonly onRangeChange: (next: SeriesRange) => void;
  readonly snapshot: SnapshotResponse | null;
  readonly analytics: AnalyticsFacet | null;
  readonly changes: Loaded<readonly ChangeView[]>;
}): React.JSX.Element {
  const stormSignals =
    snapshot === null
      ? []
      : rankSignals(
          allSignals(snapshot).filter(
            (signal) =>
              signal.service !== undefined &&
              STORM_SERVICE_SET.has(signal.service),
          ),
        );
  const overallSeverity =
    snapshot === null
      ? "unknown"
      : worstSeverity(stormSignals.map((signal) => signal.severity));
  const stormAnalytics = selectStormAnalytics(analytics);

  return (
    <>
      <PageHeading title="The Storm" meta="Minecraft & community">
        <StatusGlyph severity={overallSeverity} />
      </PageHeading>
      <nav className="storm-quick-links" aria-label="The Storm quick links">
        <ButtonLink render={<RouterLink href="/promotion" />}>
          Promotion
        </ButtonLink>
        <ButtonLink render={<RouterLink href="/services/minecraft" />}>
          Minecraft service
        </ButtonLink>
        <ButtonLink render={<RouterLink href="/services/storm-brain" />}>
          Storm Brain
        </ButtonLink>
        <ButtonLink render={<RouterLink href="/services/storm-forum" />}>
          Storm Forum
        </ButtonLink>
        <ExternalLinkButton
          link={{
            kind: "native",
            label: "ts-mc.net",
            url: "https://ts-mc.net",
          }}
        />
        <ExternalLinkButton
          link={{
            kind: "analytics",
            label: "Storm analytics",
            url: analyticsDashboardUrl("storm-product"),
          }}
        />
      </nav>
      <StormServiceCards signals={stormSignals} />
      {stormAnalytics === null ? null : (
        <StormAnalyticsPanel analytics={stormAnalytics} />
      )}
      <Section
        title="Players, Storm Brain & cluster resources"
        actions={<RangePicker value={range} onChange={onRangeChange} />}
      >
        <div className="chart-grid">
          <SeriesChart
            preset="storm-players"
            range={range}
            title="Online players by edition"
            syncKey="storm"
          />
          <SeriesChart
            preset="storm-brain-requests"
            range={range}
            mode="bar"
            title="Storm Brain requests"
            syncKey="storm"
          />
          <SeriesChart
            preset="namespace-cpu"
            target="minecraft"
            range={range}
            title="Minecraft namespace CPU"
            syncKey="storm"
          />
          <SeriesChart
            preset="namespace-memory"
            target="minecraft"
            range={range}
            title="Minecraft namespace memory"
            syncKey="storm"
          />
        </div>
      </Section>
      <div className="ui-columns">
        <Section title="Storm signals" count={stormSignals.length}>
          <SignalList
            signals={stormSignals}
            empty="No active signals across Minecraft, Storm Brain, or Storm Forum."
            label="Storm signals"
            newIds={new Set(snapshot?.newSignalIds)}
          />
        </Section>
        <Section title="Recent changes">
          <LoadingBlock
            values={{ changes }}
            fallback={<p role="status">Loading recent changes…</p>}
            renderError={() => (
              <p role="alert">Recent changes are unavailable.</p>
            )}
          >
            {({ changes: history }, meta) => (
              <>
                <StaleNotice errors={meta.errors} />
                <ChangeTimeline
                  changes={history.filter(
                    (change) =>
                      change.service === undefined ||
                      STORM_SERVICE_SET.has(change.service),
                  )}
                />
              </>
            )}
          </LoadingBlock>
        </Section>
      </div>
    </>
  );
}

export function TheStormPage(): React.JSX.Element {
  const [range, setRange] = useRange("7d");
  const snapshotState = Loaded.fromQuery(useQuery(snapshotQuery()));
  const analyticsState = Loaded.fromQuery(useQuery(facetQuery("analytics")));
  const changesState = Loaded.fromQuery(useQuery(stormChangesQuery()));

  return (
    <main className="product-scope">
      <title>The Storm · Hub</title>
      {snapshotState.status === "error" && analyticsState.status === "error" ? (
        isSnapshotUnavailable(snapshotState.errors[0].error) ? (
          <State kind="empty">
            No ops snapshot has been ingested yet. The Temporal ops-snapshot
            workflow posts one every five minutes.
          </State>
        ) : (
          <State kind="error">
            The Storm overview is currently unavailable.
          </State>
        )
      ) : (
        <>
          <FacetStatus state={snapshotState} label="Ops snapshot" />
          <FacetStatus state={analyticsState} label="Analytics" />
          <TheStormPageView
            range={range}
            onRangeChange={setRange}
            snapshot={Loaded.getOrElse(snapshotState, null)}
            analytics={Loaded.getOrElse(analyticsState, null)?.data ?? null}
            changes={changesState}
          />
        </>
      )}
    </main>
  );
}
