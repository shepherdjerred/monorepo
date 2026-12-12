import type {
  AiReferralsOutput,
  DashboardOutput,
  DashboardSummary,
  DashboardTile,
  OverviewOutput,
  SchemaOutput,
  SitesOutput,
} from "@shepherdjerred/analytics/contract";
import type { PinterestAttributionOutput } from "@shepherdjerred/analytics/shared/ingest-contract.ts";
import { renderFunnelTable, renderRetentionTable } from "./format-explore.ts";
import {
  formatCls,
  formatCount,
  formatMs,
  formatPercent,
  formatScalar,
  formatShortTimestamp,
  formatUsd,
  renderMarkdownTable,
} from "./format-tables.ts";

export function formatSchemaMarkdown(data: SchemaOutput): string {
  const lines = [
    `## Event Schema (last ${String(data.windowDays)}d — ${String(data.events.length)} events)`,
  ];
  if (data.events.length === 0) {
    lines.push("", "_No events recorded in window._");
    return lines.join("\n");
  }
  lines.push(
    "",
    renderMarkdownTable(
      ["Event", "Count", "Sites", "Sources", "Properties", "Last Seen"],
      data.events.map((ev) => [
        ev.event,
        formatCount(ev.count),
        ev.siteKeys.join(", "),
        ev.sources.join(", "),
        ev.propertyKeys.length > 0 ? ev.propertyKeys.join(", ") : "—",
        formatShortTimestamp(ev.lastSeenAt),
      ]),
    ),
  );
  return lines.join("\n");
}

export function formatOverviewMarkdown(data: OverviewOutput): string {
  const t = data.totals;
  const lines = [
    `## Analytics Overview (last ${String(data.windowDays)}d)`,
    "",
    `- **Pageviews (24h / window):** ${formatCount(t.pageviews24h)} / ${formatCount(t.pageviewsWindow)}`,
    `- **Unique Visitors (24h / window):** ${formatCount(t.uniqueVisitors24h)} / ${formatCount(t.uniqueVisitorsWindow)}`,
    `- **Sessions (window):** ${formatCount(t.sessionsWindow)}`,
    `- **Events (24h / window):** ${formatCount(t.events24h)} / ${formatCount(t.eventsWindow)}`,
    `- **Friction & Errors (24h):** ${formatCount(t.rageclicks24h)} rageclicks, ${formatCount(t.deadClicks24h)} dead clicks, ${formatCount(t.exceptions24h)} exceptions`,
  ];

  if (data.sites.length > 0) {
    lines.push(
      "",
      "### Sites",
      "",
      renderMarkdownTable(
        [
          "Site",
          "PV (24h)",
          "PV (win)",
          "Visitors",
          "Sessions",
          "LCP p75",
          "INP p75",
          "CLS p75",
        ],
        data.sites.map((s) => [
          s.siteKey,
          formatCount(s.pageviews24h),
          formatCount(s.pageviewsWindow),
          formatCount(s.uniqueVisitorsWindow),
          formatCount(s.sessionsWindow),
          formatMs(s.p75LcpMs),
          formatMs(s.p75InpMs),
          formatCls(s.p75Cls),
        ]),
      ),
    );
  }

  if (data.topPages.length > 0) {
    lines.push(
      "",
      "### Top Pages",
      "",
      renderMarkdownTable(
        ["Site", "Path", "Pageviews", "Visitors"],
        data.topPages
          .slice(0, 10)
          .map((p) => [
            p.siteKey,
            p.pathname,
            formatCount(p.pageviews),
            formatCount(p.uniqueVisitors),
          ]),
      ),
    );
  }

  if (data.topReferrers.length > 0) {
    lines.push(
      "",
      "### Top Referrers",
      "",
      renderMarkdownTable(
        ["Domain", "Pageviews", "Visitors"],
        data.topReferrers
          .slice(0, 10)
          .map((r) => [
            r.domain,
            formatCount(r.pageviews),
            formatCount(r.uniqueVisitors),
          ]),
      ),
    );
  }

  return lines.join("\n");
}

export function formatDashboardListMarkdown(
  dashboards: readonly DashboardSummary[],
): string {
  const lines = [
    `## Dashboards (${String(dashboards.length)})`,
    "",
    renderMarkdownTable(
      ["ID", "Name", "Category", "Default Days", "Tiles"],
      dashboards.map((d) => [
        d.id,
        d.name,
        d.category,
        String(d.defaultDays),
        String(d.tileCount),
      ]),
    ),
  ];
  return lines.join("\n");
}

function formatTileBody(tile: DashboardTile): string {
  switch (tile.kind) {
    case "stat":
      return tile.items
        .map(
          (item) =>
            `- **${item.label}:** ${formatCount(item.value)}${item.unit === undefined ? "" : ` ${item.unit}`}`,
        )
        .join("\n");
    case "table":
      return tile.rows.length === 0
        ? "_No rows._"
        : renderMarkdownTable(
            tile.columns,
            tile.rows.map((row) =>
              tile.columns.map((col) => formatScalar(row[col])),
            ),
          );
    case "funnel":
      return renderFunnelTable(tile.data);
    case "retention":
      return renderRetentionTable(tile.data);
    case "trend": {
      if (tile.data.series.length === 0) return "_No series data._";
      const lastBucket = tile.data.buckets.at(-1) ?? "latest";
      return renderMarkdownTable(
        ["Series", "Total", `Latest (${lastBucket})`],
        tile.data.series.map((s) => [
          s.breakdownValue === null
            ? s.label
            : `${s.label} (${s.breakdownValue})`,
          formatCount(s.total),
          formatCount(s.values.at(-1) ?? 0),
        ]),
      );
    }
  }
}

export function formatDashboardMarkdown(data: DashboardOutput): string {
  const lines = [
    `## ${data.name} (\`${data.id}\`, last ${String(data.windowDays)}d)`,
    "",
    data.description,
  ];
  for (const tile of data.tiles) {
    lines.push("", `### ${tile.title}`, "", formatTileBody(tile));
  }
  return lines.join("\n");
}

function availableCount(value: number | null, available: boolean): string {
  return value === null || !available ? "unavailable" : formatCount(value);
}

function availableUsd(value: number | null, available: boolean): string {
  return value === null || !available ? "unavailable" : formatUsd(value);
}

function adScopeLabel(scope: string | undefined): string {
  return scope ?? "unknown";
}

export function formatPinterestMarkdown(
  data: PinterestAttributionOutput,
): string {
  const s = data.summary;
  const adScope = adScopeLabel(data.adMetricsScope);
  const trafficScope = data.trafficSiteKey ?? "all sites";
  const lines = [
    `## Pinterest Ads Attribution (last ${String(data.windowDays)}d)`,
    "",
    `- **Ad metrics scope:** ${adScope}`,
    `- **Spend:** ${formatUsd(s.spendUsd)} | **Impressions:** ${formatCount(s.impressions)} | **Clicks / Outbound:** ${formatCount(s.clicks)} / ${formatCount(s.outboundClicks)}`,
    `- **Pinterest-tagged sessions (${trafficScope}):** ${availableCount(s.sessions, s.trafficAvailable)} | **Get Started CTA:** ${availableCount(s.getStartedClicks, s.trafficAvailable)} | **Guild Installs:** ${availableCount(s.guildInstalls, data.installAttributionAvailable)}`,
    `- **Blended CPC / CPI:** ${availableUsd(s.blendedCpcUsd, true)} / ${availableUsd(s.blendedCpiUsd, data.installAttributionAvailable)}`,
    ...(data.installAttributionAvailable
      ? []
      : ["- Install attribution is unavailable."]),
    ...(data.observedScoutPinterestInstalls == null
      ? []
      : [
          `- **Self-reported Scout Pinterest install events:** ${formatCount(data.observedScoutPinterestInstalls.total)} (unverified public-ingest events; incomplete coverage, not a historical install total).`,
        ]),
    "- Ad metrics reflect the last imported data and may be stale.",
  ];

  if (data.campaigns.length === 0) {
    lines.push("", "_No Pinterest campaigns recorded in window._");
    return lines.join("\n");
  }

  lines.push(
    "",
    renderMarkdownTable(
      [
        "Campaign",
        "Status",
        "Spend",
        "Impr",
        "Clicks",
        "CTR",
        "Sessions",
        "CTA",
        "Installs",
        "CPI",
      ],
      data.campaigns.map((c) => [
        c.name,
        c.status,
        formatUsd(c.spendUsd),
        formatCount(c.impressions),
        formatCount(c.clicks),
        c.ctr === null ? "—" : formatPercent(c.ctr),
        availableCount(c.sessions, c.trafficAvailable),
        availableCount(c.getStartedClicks, c.trafficAvailable),
        availableCount(c.guildInstalls, data.installAttributionAvailable),
        availableUsd(c.costPerInstallUsd, data.installAttributionAvailable),
      ]),
    ),
  );
  return lines.join("\n");
}

export function formatSitesMarkdown(data: SitesOutput): string {
  const lines = [`## Analytics Sites (${String(data.sites.length)})`];
  if (data.sites.length === 0) {
    lines.push("", "_No sites configured._");
    return lines.join("\n");
  }
  lines.push(
    "",
    renderMarkdownTable(
      ["Site Key", "Hostname", "Aliases", "Enabled"],
      data.sites.map((s) => [
        s.siteKey,
        s.hostname,
        s.aliases.length > 0 ? s.aliases.join(", ") : "—",
        s.enabled ? "yes" : "no",
      ]),
    ),
  );
  return lines.join("\n");
}

export function formatAiReferralsMarkdown(data: AiReferralsOutput): string {
  const s = data.summary;
  const lines = [
    `## AI Referrals (last ${String(data.windowDays)}d)`,
    "",
    `- **AI Pageviews:** ${formatCount(s.pageviews)} (${s.sharePercent.toFixed(2)}% of ${formatCount(s.totalPageviews)} total pageviews)`,
    `- **Unique Visitors:** ${formatCount(s.uniqueVisitors)} | **Sessions:** ${formatCount(s.sessions)}`,
  ];

  if (data.byProvider.length === 0) {
    lines.push("", "_No AI referrals recorded in window._");
    return lines.join("\n");
  }

  lines.push(
    "",
    "### By Provider",
    "",
    renderMarkdownTable(
      [
        "Provider",
        "Pageviews",
        "Visitors",
        "Sessions",
        "By Referrer",
        "By UTM",
      ],
      data.byProvider.map((p) => [
        `${p.label} (\`${p.provider}\`)`,
        formatCount(p.pageviews),
        formatCount(p.uniqueVisitors),
        formatCount(p.sessions),
        formatCount(p.matchedByReferrer),
        formatCount(p.matchedByUtm),
      ]),
    ),
  );

  if (data.bySite.length > 0) {
    lines.push(
      "",
      "### By Site",
      "",
      renderMarkdownTable(
        ["Site", "Pageviews", "Visitors", "Sessions", "Top Provider"],
        data.bySite.map((site) => [
          site.siteKey,
          formatCount(site.pageviews),
          formatCount(site.uniqueVisitors),
          formatCount(site.sessions),
          site.topProvider ?? "—",
        ]),
      ),
    );
  }

  if (data.topLandingPages.length > 0) {
    lines.push(
      "",
      "### Top Landing Pages",
      "",
      renderMarkdownTable(
        ["Site", "Host", "Path", "Provider", "Pageviews", "Visitors"],
        data.topLandingPages.map((page) => [
          page.siteKey,
          page.host,
          page.pathname,
          page.provider,
          formatCount(page.pageviews),
          formatCount(page.uniqueVisitors),
        ]),
      ),
    );
  }

  return lines.join("\n");
}
