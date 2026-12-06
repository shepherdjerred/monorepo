import type {
  BotSettings,
  BotTrafficResult,
  DnsAnalyticsEntry,
  EdgeZone,
  HttpSummary,
  R2Analytics,
  RumAnalytics,
  RumSite,
  SpeedMetricReport,
  SpeedObservatoryPage,
  StatusBreakdownEntry,
  TopHostEntry,
  TopPathEntry,
} from "@shepherdjerred/ops-clients/web-insights/edge-types.ts";

export function formatNumber(value: number): string {
  return value.toLocaleString("en-US");
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${String(bytes)} B`;
  }
  const units = ["KB", "MB", "GB", "TB", "PB"] as const;
  let scaled = bytes / 1024;
  let unitIndex = 0;
  while (scaled >= 1024 && unitIndex < units.length - 1) {
    scaled /= 1024;
    unitIndex += 1;
  }
  const decimals = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
  const unit = units[unitIndex] ?? "PB";
  return `${scaled.toFixed(decimals)} ${unit}`;
}

export function formatPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

export function formatMs(ms: number | null): string {
  return ms === null ? "-" : `${formatNumber(Math.round(ms))} ms`;
}

export function formatCls(cls: number | null): string {
  return cls === null ? "-" : cls.toFixed(3);
}

export function renderTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const widths = headers.map((header, index) => {
    let maxWidth = header.length;
    for (const row of rows) {
      const cell = row[index] ?? "";
      if (cell.length > maxWidth) {
        maxWidth = cell.length;
      }
    }
    return maxWidth;
  });

  const formatRow = (cells: readonly string[]): string =>
    `| ${cells.map((cell, index) => cell.padEnd(widths[index] ?? cell.length)).join(" | ")} |`;

  const separator = `| ${widths.map((width) => "-".repeat(Math.max(3, width))).join(" | ")} |`;
  return [
    formatRow(headers),
    separator,
    ...rows.map((row) => formatRow(row)),
  ].join("\n");
}

export function formatZonesTable(zones: readonly EdgeZone[]): string {
  const lines = ["## Cloudflare Zones", ""];
  if (zones.length === 0) {
    lines.push("No zones found.");
    return lines.join("\n");
  }
  lines.push(
    renderTable(
      ["Zone", "Status", "Plan", "Zone ID", "Account ID"],
      zones.map((zone) => [
        zone.name,
        zone.status,
        zone.planName,
        zone.id,
        zone.accountId,
      ]),
    ),
  );
  return lines.join("\n");
}

export function formatSummaryTable(
  zoneName: string,
  sinceDate: string,
  untilDate: string,
  summary: HttpSummary,
): string {
  const lines = [
    `## Edge Summary: ${zoneName} (${sinceDate} to ${untilDate})`,
    "",
    `- **Requests:** ${formatNumber(summary.totals.requests)} (${formatNumber(summary.totals.cachedRequests)} cached, ${formatPercent(summary.totals.cacheHitRatio)} cache hit)`,
    `- **Page Views:** ${formatNumber(summary.totals.pageViews)} | **Bandwidth:** ${formatBytes(summary.totals.bytes)} | **Threats:** ${formatNumber(summary.totals.threats)}`,
    "",
  ];
  if (summary.days.length === 0) {
    lines.push("No daily HTTP analytics data found for this window.");
    return lines.join("\n");
  }
  lines.push(
    renderTable(
      [
        "Date",
        "Requests",
        "Cached",
        "Cache Hit",
        "Page Views",
        "Bytes",
        "Threats",
        "Uniques",
      ],
      summary.days.map((day) => [
        day.date,
        formatNumber(day.requests),
        formatNumber(day.cachedRequests),
        formatPercent(day.cacheHitRatio),
        formatNumber(day.pageViews),
        formatBytes(day.bytes),
        formatNumber(day.threats),
        formatNumber(day.uniques),
      ]),
    ),
  );
  return lines.join("\n");
}

export function formatHostsTable(
  zoneName: string,
  windowLabel: string,
  hosts: readonly TopHostEntry[],
): string {
  const lines = [`## Top Hosts: ${zoneName} (${windowLabel})`, ""];
  if (hosts.length === 0) {
    lines.push("No host traffic found for this window.");
    return lines.join("\n");
  }
  lines.push(
    renderTable(
      ["Host", "Requests", "Visits", "Bytes"],
      hosts.map((entry) => [
        entry.host,
        formatNumber(entry.requests),
        formatNumber(entry.visits),
        formatBytes(entry.bytes),
      ]),
    ),
  );
  return lines.join("\n");
}

export function formatPathsTable(
  zoneName: string,
  windowLabel: string,
  paths: readonly TopPathEntry[],
): string {
  const lines = [`## Top Paths: ${zoneName} (${windowLabel})`, ""];
  if (paths.length === 0) {
    lines.push("No path traffic found matching filters.");
    return lines.join("\n");
  }
  lines.push(
    renderTable(
      ["Path", "Status", "Cache", "Requests", "Bytes"],
      paths.map((entry) => [
        entry.path,
        String(entry.status),
        entry.cacheStatus,
        formatNumber(entry.requests),
        formatBytes(entry.bytes),
      ]),
    ),
  );
  return lines.join("\n");
}

export function formatStatusesTable(
  zoneName: string,
  windowLabel: string,
  statuses: readonly StatusBreakdownEntry[],
): string {
  const lines = [`## HTTP Status Breakdown: ${zoneName} (${windowLabel})`, ""];
  if (statuses.length === 0) {
    lines.push("No status breakdown data found for this window.");
    return lines.join("\n");
  }
  lines.push(
    renderTable(
      ["Status", "Cache", "Requests", "Share", "Bytes"],
      statuses.map((entry) => [
        String(entry.status),
        entry.cacheStatus,
        formatNumber(entry.requests),
        formatPercent(entry.share),
        formatBytes(entry.bytes),
      ]),
    ),
  );
  return lines.join("\n");
}

function formatBoolOrNull(value: boolean | null): string {
  return value === null ? "-" : String(value);
}

function formatBotSettingsSection(settings: BotSettings): readonly string[] {
  return [
    "### Bot Management Settings",
    "",
    renderTable(
      ["Setting", "Value"],
      [
        ["ai_bots_protection", settings.ai_bots_protection ?? "-"],
        ["ai_training", settings.ai_training ?? "-"],
        ["crawler_protection", settings.crawler_protection ?? "-"],
        ["content_bots_protection", settings.content_bots_protection ?? "-"],
        ["fight_mode", formatBoolOrNull(settings.fight_mode)],
        ["enable_js", formatBoolOrNull(settings.enable_js)],
      ],
    ),
    "",
  ];
}

export function formatBotsReport(params: {
  readonly zoneName: string;
  readonly windowLabel: string;
  readonly category: string;
  readonly includePaths: boolean;
  readonly traffic: BotTrafficResult;
  readonly settings?: BotSettings | undefined;
}): string {
  const lines = [
    `## Bot Traffic: ${params.zoneName} (${params.windowLabel}, category: ${params.category})`,
    "",
  ];
  if (params.settings !== undefined) {
    lines.push(...formatBotSettingsSection(params.settings));
  }
  if (params.traffic.byCategory.length > 0) {
    lines.push("### By Category", "");
    lines.push(
      renderTable(
        ["Category", "Requests", "Bytes"],
        params.traffic.byCategory.map((item) => [
          item.category,
          formatNumber(item.requests),
          formatBytes(item.bytes),
        ]),
      ),
    );
    lines.push("");
  }
  if (params.traffic.entries.length === 0) {
    lines.push("No matching bot requests found for this window.");
    return lines.join("\n");
  }
  const headers = params.includePaths
    ? ["Bot", "Category", "Status", "Path", "Requests", "Bytes"]
    : ["Bot", "Category", "Status", "Requests", "Bytes", "User-Agent"];
  const rows = params.traffic.entries.map((entry) =>
    params.includePaths
      ? [
          entry.botName,
          entry.category,
          String(entry.status),
          entry.path ?? "-",
          formatNumber(entry.requests),
          formatBytes(entry.bytes),
        ]
      : [
          entry.botName,
          entry.category,
          String(entry.status),
          formatNumber(entry.requests),
          formatBytes(entry.bytes),
          entry.userAgent.length > 72
            ? `${entry.userAgent.slice(0, 69)}...`
            : entry.userAgent,
        ],
  );
  lines.push("### Top Bot Requests", "", renderTable(headers, rows));
  return lines.join("\n");
}

export function formatRumReport(
  windowLabel: string,
  sites: readonly RumSite[],
  analytics: RumAnalytics,
): string {
  const siteLabels = new Map<string, string>();
  for (const site of sites) {
    siteLabels.set(site.siteTag, site.host ?? site.zoneName ?? site.siteTag);
  }
  const lines = [`## Cloudflare RUM / Web Analytics (${windowLabel})`, ""];
  if (analytics.pageloads.length === 0 && analytics.webVitals.length === 0) {
    lines.push("No RUM pageload or Web Vitals events found for this window.");
    return lines.join("\n");
  }
  if (analytics.pageloads.length > 0) {
    lines.push("### Pageloads & Visits", "");
    lines.push(
      renderTable(
        ["Host", "Site Tag", "Visits", "Pageloads"],
        analytics.pageloads.map((entry) => [
          entry.requestHost,
          entry.siteTag,
          formatNumber(entry.visits),
          formatNumber(entry.pageloads),
        ]),
      ),
    );
    lines.push("");
  }
  if (analytics.webVitals.length > 0) {
    lines.push("### Core Web Vitals (p75)", "");
    lines.push(
      renderTable(
        [
          "Site",
          "Samples",
          "LCP p75",
          "INP p75",
          "CLS p75",
          "FCP p75",
          "TTFB p75",
        ],
        analytics.webVitals.map((entry) => [
          siteLabels.get(entry.siteTag) ?? entry.siteTag,
          formatNumber(entry.samples),
          formatMs(entry.lcpP75Ms),
          formatMs(entry.inpP75Ms),
          formatCls(entry.clsP75),
          formatMs(entry.fcpP75Ms),
          formatMs(entry.ttfbP75Ms),
        ]),
      ),
    );
  }
  return lines.join("\n");
}

export function formatDnsTable(
  zoneName: string,
  windowLabel: string,
  entries: readonly DnsAnalyticsEntry[],
): string {
  const lines = [`## DNS Analytics: ${zoneName} (${windowLabel})`, ""];
  if (entries.length === 0) {
    lines.push("No DNS queries found matching filters.");
    return lines.join("\n");
  }
  lines.push(
    renderTable(
      ["Query Name", "Type", "Response Code", "Count"],
      entries.map((entry) => [
        entry.queryName,
        entry.queryType,
        entry.responseCode,
        formatNumber(entry.count),
      ]),
    ),
  );
  return lines.join("\n");
}

export function formatR2Report(
  windowLabel: string,
  analytics: R2Analytics,
): string {
  const lines = [`## Cloudflare R2 Analytics (${windowLabel})`, ""];
  if (
    analytics.storage.length === 0 &&
    analytics.operations.length === 0 &&
    analytics.bandwidth.length === 0
  ) {
    lines.push("No R2 telemetry found for this window.");
    return lines.join("\n");
  }
  if (analytics.storage.length > 0) {
    lines.push("### Storage", "");
    lines.push(
      renderTable(
        ["Bucket", "Objects", "Payload Size", "Metadata Size", "Uploads"],
        analytics.storage.map((entry) => [
          entry.bucketName,
          formatNumber(entry.objectCount),
          formatBytes(entry.payloadSize),
          formatBytes(entry.metadataSize),
          formatNumber(entry.uploadCount),
        ]),
      ),
    );
    lines.push("");
  }
  if (analytics.bandwidth.length > 0) {
    lines.push("### Bandwidth", "");
    lines.push(
      renderTable(
        ["Bucket", "Download", "Upload"],
        analytics.bandwidth.map((entry) => [
          entry.bucketName,
          formatBytes(entry.bytesDownload),
          formatBytes(entry.bytesUpload),
        ]),
      ),
    );
    lines.push("");
  }
  if (analytics.operations.length > 0) {
    lines.push("### Operations", "");
    lines.push(
      renderTable(
        ["Bucket", "Action", "Status", "Requests", "Response Bytes"],
        analytics.operations.map((entry) => [
          entry.bucketName,
          entry.actionType,
          entry.actionStatus,
          formatNumber(entry.requests),
          formatBytes(entry.responseBytes),
        ]),
      ),
    );
  }
  return lines.join("\n");
}

function formatScore(report: SpeedMetricReport | null): string {
  const score = report?.performanceScore;
  return score === undefined || score === null
    ? "-"
    : String(Math.round(score));
}

export function formatSpeedTable(
  zoneName: string,
  pages: readonly SpeedObservatoryPage[],
): string {
  const lines = [`## Speed Observatory: ${zoneName}`, ""];
  if (pages.length === 0) {
    lines.push("No Speed Observatory pages configured for this zone.");
    return lines.join("\n");
  }
  lines.push(
    renderTable(
      [
        "URL",
        "Region",
        "Tested",
        "Mobile Score",
        "Mobile LCP",
        "Desktop Score",
        "Desktop LCP",
      ],
      pages.map((page) => [
        page.url,
        page.region ?? "-",
        page.latestTest?.date.slice(0, 10) ?? "-",
        formatScore(page.latestTest?.mobile ?? null),
        formatMs(page.latestTest?.mobile?.lcpMs ?? null),
        formatScore(page.latestTest?.desktop ?? null),
        formatMs(page.latestTest?.desktop?.lcpMs ?? null),
      ]),
    ),
  );
  return lines.join("\n");
}
