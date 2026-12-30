import {
  DataTable,
  Section,
  State,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { RouterLink } from "@shepherdjerred/console-client";
import type { AnalyticsFunnel } from "@shepherdjerred/ops-model/facets.ts";
import {
  createCoreVitalColumns,
  createIntegerColumn,
  createTrafficMetricColumns,
} from "#client/components/table-columns.tsx";
import { formatInteger } from "#client/format.ts";

export type CombinedSiteRow = {
  readonly siteKey: string;
  readonly hostname: string;
  readonly pageviews24h: number;
  readonly pageviewsWindow: number;
  readonly dau: number;
  readonly wau: number;
  readonly p75LcpMs: number | null;
  readonly p75InpMs: number | null;
  readonly rageclicks24h: number;
  readonly deadClicks24h: number;
};

export type TopPageRow = {
  readonly siteKey: string;
  readonly host: string;
  readonly pathname: string;
  readonly pageviews: number;
  readonly uniqueVisitors: number;
};

export type TopReferrerRow = {
  readonly domain: string;
  readonly pageviews: number;
  readonly uniqueVisitors: number;
};

const FUNNEL_DASHBOARD_LINKS: Readonly<Record<string, string>> = {
  scout: "/dashboards/scout-growth",
  storm: "/dashboards/storm-product",
  streambot: "/dashboards/streambot-usage",
};

export const SITE_COLUMNS: readonly DataTableColumn<CombinedSiteRow>[] = [
  {
    key: "siteKey",
    header: "Site",
    isRowHeader: true,
    render: (row) => (
      <RouterLink
        href={`/dashboards/website-metrics?siteKey=${encodeURIComponent(row.siteKey)}`}
        className="an-link"
      >
        {row.siteKey}
      </RouterLink>
    ),
    sortValue: (row) => row.siteKey,
  },
  {
    key: "hostname",
    header: "Host",
    fill: true,
    render: (row) => (
      <span className="ui-mono ui-truncate" title={row.hostname}>
        {row.hostname}
      </span>
    ),
    sortValue: (row) => row.hostname,
  },
  createIntegerColumn("pageviews24h", "24h PVs", (row) => row.pageviews24h),
  createIntegerColumn("dau", "DAU", (row) => row.dau),
  createIntegerColumn("wau", "WAU", (row) => row.wau),
  ...createCoreVitalColumns<CombinedSiteRow>(),
  createIntegerColumn(
    "rageclicks24h",
    "Rageclicks",
    (row) => row.rageclicks24h,
  ),
];

const PAGE_COLUMNS: readonly DataTableColumn<TopPageRow>[] = [
  {
    key: "pathname",
    header: "Page",
    isRowHeader: true,
    fill: true,
    render: (row) => (
      <span
        className="ui-mono ui-truncate"
        title={`${row.host}${row.pathname}`}
      >
        {row.siteKey}:{row.pathname}
      </span>
    ),
    sortValue: (row) => `${row.siteKey}${row.pathname}`,
  },
  ...createTrafficMetricColumns<TopPageRow>(),
];

const REFERRER_COLUMNS: readonly DataTableColumn<TopReferrerRow>[] = [
  {
    key: "domain",
    header: "Referrer Domain",
    isRowHeader: true,
    fill: true,
    render: (row) => <span className="ui-mono">{row.domain}</span>,
    sortValue: (row) => row.domain,
  },
  ...createTrafficMetricColumns<TopReferrerRow>(),
];

export function TopPagesAndReferrers({
  topPages,
  topReferrers,
}: {
  readonly topPages: readonly TopPageRow[];
  readonly topReferrers: readonly TopReferrerRow[];
}): React.JSX.Element {
  return (
    <div className="ui-columns">
      <Section title="Top Pages" count={topPages.length}>
        <DataTable
          caption="Top pages"
          hideCaption
          rows={topPages}
          rowKey={(row) => `${row.siteKey}:${row.pathname}`}
          columns={PAGE_COLUMNS}
          defaultSort={{ key: "pageviews", direction: "descending" }}
          initialCap={10}
          stack
          keyboardNavigation
          exportFilename="analytics-top-pages"
          emptyMessage="No pageviews recorded in this window."
        />
      </Section>

      <Section title="Top External Referrers" count={topReferrers.length}>
        <DataTable
          caption="Top external referrers"
          hideCaption
          rows={topReferrers}
          rowKey={(row) => row.domain}
          columns={REFERRER_COLUMNS}
          defaultSort={{ key: "pageviews", direction: "descending" }}
          initialCap={10}
          stack
          keyboardNavigation
          exportFilename="analytics-top-referrers"
          emptyMessage="No external referrers in this window."
        />
      </Section>
    </div>
  );
}

export function ProductFunnelsSection({
  funnels,
}: {
  readonly funnels: readonly AnalyticsFunnel[];
}): React.JSX.Element {
  return (
    <Section title="Product Funnels" count={funnels.length}>
      {funnels.length === 0 ? (
        <State kind="empty">No product funnel summaries available.</State>
      ) : (
        <div className="an-funnel-cards">
          {funnels.map((funnel) => {
            const target = FUNNEL_DASHBOARD_LINKS[funnel.id];
            return (
              <article key={funnel.id} className="an-funnel-card">
                <div className="an-funnel-card-head">
                  <h3 className="an-funnel-card-title">{funnel.name}</h3>
                  {target === undefined ? null : (
                    <RouterLink href={target} className="an-link">
                      Dashboard →
                    </RouterLink>
                  )}
                </div>
                <ul className="an-funnel-card-rows">
                  {funnel.steps.map((step) => (
                    <li key={step.label} className="an-funnel-card-row">
                      <span className="ui-muted">{step.label}</span>
                      <span className="ui-mono">
                        {formatInteger(step.count24h)} (24h) ·{" "}
                        {formatInteger(step.count7d)} (7d)
                      </span>
                    </li>
                  ))}
                </ul>
              </article>
            );
          })}
        </div>
      )}
    </Section>
  );
}
