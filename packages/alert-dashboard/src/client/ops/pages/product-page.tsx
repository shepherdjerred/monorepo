import { Section, State, StatusGlyph } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { findSection } from "@shepherdjerred/ops-model/assemble.ts";
import type { AnalyticsFacet } from "@shepherdjerred/ops-model/facets.ts";
import type { Severity } from "@shepherdjerred/ops-model/severity.ts";
import type {
  Metric,
  SnapshotResponse,
} from "@shepherdjerred/ops-model/snapshot.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { useQuery } from "@tanstack/react-query";

import { SeriesChart } from "#client/charts/series-chart.tsx";
import { useRange } from "#client/charts/use-range.ts";
import {
  facetQuery,
  isSnapshotUnavailable,
  snapshotQuery,
} from "#client/ops/ops-api.ts";
import {
  ExternalLinkButton,
  MetricStrip,
  PageHeading,
  RangePicker,
  SectionSummary,
} from "#client/ops/ops-ui.tsx";
import { SignalList } from "#client/ops/signal-list.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";
import type { SeriesRange } from "#shared/ops-schema";
import "#styles/product.css";

import { ProductAnalyticsSections } from "./product-sections.tsx";

export type LcpBadge = {
  readonly label: "Good" | "Needs improvement" | "Poor" | "No data";
  readonly glyph: "✓" | "!" | "✕" | "—";
  readonly tone: "ok" | "warning" | "error" | "neutral";
};

/** Core Web Vitals p75 LCP classification: <=2500ms Good, <=4000ms Needs improvement, >4000ms Poor. */
export function classifyLcpMs(value: number | null): LcpBadge {
  if (value === null || !Number.isFinite(value)) {
    return { label: "No data", glyph: "—", tone: "neutral" };
  }
  if (value <= 2500) {
    return { label: "Good", glyph: "✓", tone: "ok" };
  }
  return value <= 4000
    ? { label: "Needs improvement", glyph: "!", tone: "warning" }
    : { label: "Poor", glyph: "✕", tone: "error" };
}

/** Step-to-step retention percentage in `[0, 100]`. */
export function computeStepRetention(
  current: number,
  previous: number | null,
): number {
  if (previous === null) {
    return 100;
  }
  return !Number.isFinite(previous) ||
    previous <= 0 ||
    !Number.isFinite(current)
    ? 0
    : Math.min(100, Math.max(0, Math.round((current / previous) * 100)));
}

function analyticsKpi(
  id: string,
  label: string,
  value: number | null,
  severity: Severity,
): Metric {
  return { id, label, value, unit: "count", severity, source: "analytics" };
}

function buildHeadlineMetrics(
  analytics: AnalyticsFacet | null,
): readonly Metric[] {
  const baseSeverity: Severity = analytics === null ? "unknown" : "ok";
  const exceptions = analytics?.totalExceptions24h ?? null;
  const exceptionSeverity: Severity =
    exceptions === null ? "unknown" : exceptions > 0 ? "warning" : "ok";
  return [
    analyticsKpi(
      "analytics.pageviews.24h",
      "24h pageviews",
      analytics?.totalPageviews24h ?? null,
      baseSeverity,
    ),
    analyticsKpi(
      "analytics.dau.24h",
      "24h active users (DAU)",
      analytics?.totalDau24h ?? null,
      baseSeverity,
    ),
    analyticsKpi(
      "analytics.wau.7d",
      "7d weekly active users (WAU)",
      analytics?.totalWau7d ?? null,
      baseSeverity,
    ),
    analyticsKpi(
      "analytics.exceptions.24h",
      "24h client exceptions",
      exceptions,
      exceptionSeverity,
    ),
  ];
}

export function ProductPageView({
  range,
  onRangeChange,
  snapshot,
  analytics,
}: {
  readonly range: SeriesRange;
  readonly onRangeChange: (next: SeriesRange) => void;
  readonly snapshot: SnapshotResponse | null;
  readonly analytics: AnalyticsFacet | null;
}): React.JSX.Element {
  const productSection =
    snapshot === null ? null : findSection(snapshot, "product");
  const kpis = buildHeadlineMetrics(analytics);

  return (
    <>
      <PageHeading title="Product" meta="Web analytics & vitals">
        <ExternalLinkButton
          link={{
            kind: "analytics",
            label: "Analytics",
            url: APP_HOSTS.analytics,
          }}
        />
        {productSection === null ? null : (
          <StatusGlyph severity={productSection.severity} />
        )}
      </PageHeading>
      {productSection === null ? null : (
        <SectionSummary
          section={productSection}
          headingId="product-probe-summary"
        />
      )}
      <section aria-label="Headline analytics metrics">
        <MetricStrip metrics={kpis} />
      </section>
      <Section
        title="Traffic & Web Vitals trends"
        actions={<RangePicker value={range} onChange={onRangeChange} />}
      >
        <div className="chart-grid">
          <SeriesChart
            preset="analytics-pageviews-by-site"
            range={range}
            mode="stacked-area"
            title="Pageviews by site (24h rolling)"
            syncKey="product"
          />
          <SeriesChart
            preset="analytics-dau-by-site"
            range={range}
            title="Daily active users by site"
            syncKey="product"
          />
          <SeriesChart
            preset="analytics-lcp-p75"
            range={range}
            threshold={{ value: 2500, label: "CWV good 2.5s", tone: "warning" }}
            title="Web Vitals p75 LCP"
            syncKey="product"
          />
          <SeriesChart
            preset="scout-matches"
            range={range}
            mode="bar"
            title="Scout matches processed"
            syncKey="product"
          />
          <SeriesChart
            preset="web_insights_gsc_clicks"
            range={range}
            title="GSC 7-day search clicks by site"
            syncKey="product"
          />
          <SeriesChart
            preset="web_insights_ai_bot_errors"
            range={range}
            threshold={{ value: 0.05, label: "5% 5xx alert", tone: "warning" }}
            title="AI search bot 5xx error rate (24h)"
            syncKey="product"
          />
        </div>
      </Section>
      {analytics === null ? (
        <State kind="empty">No analytics facet has been ingested yet.</State>
      ) : (
        <ProductAnalyticsSections
          analytics={analytics}
          classifyLcp={classifyLcpMs}
          computeRetention={computeStepRetention}
        />
      )}
      {productSection === null || productSection.signals.length === 0 ? null : (
        <Section title="Product signals" count={productSection.signals.length}>
          <SignalList
            signals={productSection.signals}
            empty="No product signals."
            label="Product signals"
            newIds={new Set(snapshot?.newSignalIds)}
          />
        </Section>
      )}
    </>
  );
}

export function ProductPage(): React.JSX.Element {
  const [range, setRange] = useRange("7d");
  const snapshotState = Loaded.fromQuery(useQuery(snapshotQuery()));
  const analyticsState = Loaded.fromQuery(useQuery(facetQuery("analytics")));

  const snapshot = Loaded.getOrElse(snapshotState, null);
  const analyticsEnvelope = Loaded.getOrElse(analyticsState, null);
  const degradedErrors = [
    ...(snapshotState.status === "degraded" ? snapshotState.errors : []),
    ...(analyticsState.status === "degraded" ? analyticsState.errors : []),
  ];

  return (
    <main className="product-scope">
      <title>Product · Hub</title>
      <StaleNotice errors={degradedErrors} />
      {snapshotState.status === "error" && analyticsState.status === "error" ? (
        isSnapshotUnavailable(snapshotState.errors[0].error) ? (
          <State kind="empty">
            No ops snapshot has been ingested yet. The Temporal ops-snapshot
            workflow posts one every five minutes.
          </State>
        ) : (
          <State kind="error">
            Product telemetry is currently unavailable.
          </State>
        )
      ) : (
        <ProductPageView
          range={range}
          onRangeChange={setRange}
          snapshot={snapshot}
          analytics={analyticsEnvelope?.data ?? null}
        />
      )}
    </main>
  );
}
