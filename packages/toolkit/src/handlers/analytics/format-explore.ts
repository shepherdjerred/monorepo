import type {
  FrictionOutput,
  FunnelOutput,
  LiveEventsOutput,
  RetentionOutput,
  SessionTimelineOutput,
  SqlQueryOutput,
} from "@shepherdjerred/analytics/contract";
import type { SqlFormat } from "./args.ts";
import {
  formatCls,
  formatCount,
  formatMs,
  formatPercent,
  formatScalar,
  formatShortTimestamp,
  renderCsv,
  renderMarkdownTable,
} from "./format-tables.ts";

function formatWindowLabel(minutes: number): string {
  if (minutes % (60 * 24) === 0) return `${String(minutes / (60 * 24))}d`;
  if (minutes % 60 === 0) return `${String(minutes / 60)}h`;
  return `${String(minutes)}m`;
}

export function renderFunnelTable(data: FunnelOutput): string {
  const rows = data.steps.map((step) => [
    String(step.index + 1),
    step.label === step.event ? step.event : `${step.label} (${step.event})`,
    formatCount(step.count),
    formatPercent(step.conversionRateFromStart),
    formatPercent(step.conversionRateFromPrevious),
    step.medianSecondsFromPrevious === null
      ? "—"
      : `${String(Math.round(step.medianSecondsFromPrevious))}s`,
  ]);
  return renderMarkdownTable(
    ["#", "Step", "Count", "From Start", "From Prev", "Median Time"],
    rows,
  );
}

export function formatFunnelMarkdown(data: FunnelOutput): string {
  const lines = [
    `## Funnel (window: ${formatWindowLabel(data.windowMinutes)}, overall: ${formatPercent(data.overallConversionRate)})`,
    "",
    renderFunnelTable(data),
  ];
  return lines.join("\n");
}

export function renderRetentionTable(data: RetentionOutput): string {
  if (data.cohorts.length === 0) return "_No cohorts in window._";
  const prefix = data.period === "day" ? "D" : "W";
  const headers = [
    "Cohort",
    "Size",
    ...Array.from(
      { length: data.periods },
      (_, idx) => `${prefix}${String(idx)}`,
    ),
  ];
  const rows = data.cohorts.map((cohort) => [
    cohort.cohortStart,
    formatCount(cohort.cohortSize),
    ...Array.from({ length: data.periods }, (_, idx) => {
      const rate = cohort.rates[idx];
      return rate === undefined ? "—" : formatPercent(rate);
    }),
  ]);
  return renderMarkdownTable(headers, rows);
}

export function formatRetentionMarkdown(data: RetentionOutput): string {
  const lines = [
    `## Retention (${data.period}ly, tz: ${data.timezone})`,
    "",
    renderRetentionTable(data),
  ];
  return lines.join("\n");
}

export function formatFrictionMarkdown(data: FrictionOutput): string {
  const lines = [
    `## UX Friction Hotspots (last ${String(data.windowDays)}d)`,
    "",
    `- **Rageclicks:** ${formatCount(data.totals.rageclicks)}`,
    `- **Dead clicks:** ${formatCount(data.totals.deadClicks)}`,
    `- **Affected sessions:** ${formatCount(data.totals.affectedSessions)}`,
  ];

  if (data.hotspots.length === 0) {
    lines.push("", "_No friction hotspots recorded in window._");
    return lines.join("\n");
  }

  lines.push(
    "",
    renderMarkdownTable(
      [
        "Site",
        "Path",
        "Selector",
        "Rage",
        "Dead",
        "Sessions",
        "Sample Session",
      ],
      data.hotspots.map((h) => [
        h.siteKey,
        h.pathname,
        h.selector,
        formatCount(h.rageclicks),
        formatCount(h.deadClicks),
        formatCount(h.affectedSessions),
        h.sampleSessionId ?? "—",
      ]),
    ),
  );
  return lines.join("\n");
}

function summarizeEventProps(
  ev: SessionTimelineOutput["events"][number],
): string {
  const parts: string[] = [];
  if (ev.dwellMs !== null) parts.push(`dwell=${formatMs(ev.dwellMs)}`);
  if (ev.maxScrollPct !== null)
    parts.push(`scroll=${String(ev.maxScrollPct)}%`);
  if (ev.lcpMs !== null) parts.push(`lcp=${formatMs(ev.lcpMs)}`);
  if (ev.inpMs !== null) parts.push(`inp=${formatMs(ev.inpMs)}`);
  if (ev.cls !== null) parts.push(`cls=${formatCls(ev.cls)}`);
  const selector = ev.properties["selector"];
  if (typeof selector === "string" && selector.length > 0) {
    parts.push(`selector=${selector}`);
  }
  const propKeys = Object.keys(ev.properties).filter((k) => k !== "selector");
  if (propKeys.length > 0) {
    const preview = propKeys
      .slice(0, 3)
      .map((k) => `${k}=${formatScalar(ev.properties[k])}`)
      .join(", ");
    parts.push(preview);
  }
  return parts.length > 0 ? parts.join(" · ") : "—";
}

export function formatSessionMarkdown(data: SessionTimelineOutput): string {
  const geo = [data.city, data.countryCode].filter(Boolean).join(", ") || "—";
  const device =
    [data.browser, data.os, data.deviceType].filter(Boolean).join(" / ") || "—";
  const attribution =
    [
      data.utmSource === null ? null : `utm_source=${data.utmSource}`,
      data.utmCampaign === null ? null : `utm_campaign=${data.utmCampaign}`,
      data.referrerDomain === null ? null : `ref=${data.referrerDomain}`,
    ]
      .filter(Boolean)
      .join(", ") || "direct";

  const lines = [
    `## Session: \`${data.sessionId}\``,
    "",
    `- **Site:** ${data.siteKey}${data.host === null ? "" : ` (${data.host})`}`,
    `- **Person / Distinct ID:** \`${data.personId}\` / \`${data.distinctId}\``,
    `- **Window:** ${formatShortTimestamp(data.startedAt)} -> ${formatShortTimestamp(data.endedAt)} (${formatMs(data.durationMs)})`,
    `- **Client:** ${device} · ${geo}`,
    `- **Attribution:** ${attribution}`,
    "",
    renderMarkdownTable(
      ["Time", "Event", "Path", "Details"],
      data.events.map((ev) => [
        formatShortTimestamp(ev.occurredAt),
        ev.event,
        ev.pathname ?? "—",
        summarizeEventProps(ev),
      ]),
    ),
  ];
  return lines.join("\n");
}

export function formatEventsMarkdown(data: LiveEventsOutput): string {
  const lines = [`## Live Events (${String(data.items.length)})`];
  if (data.items.length === 0) {
    lines.push("", "_No events matched._");
    return lines.join("\n");
  }

  lines.push(
    "",
    renderMarkdownTable(
      ["Time", "Site", "Event", "Source", "Distinct ID", "Guild", "Path"],
      data.items.map((item) => [
        formatShortTimestamp(item.occurredAt),
        item.siteKey,
        item.event,
        item.source,
        item.distinctId,
        item.guildId ?? "—",
        item.pathname ?? "—",
      ]),
    ),
  );
  if (data.nextBefore !== null) {
    lines.push("", `_Next page cursor: \`--before ${data.nextBefore}\`_`);
  }
  return lines.join("\n");
}

export function formatSqlOutput(
  data: SqlQueryOutput,
  format: SqlFormat,
): string {
  if (format === "json") {
    return JSON.stringify(data, null, 2);
  }
  if (format === "csv") {
    return renderCsv(data.columns, data.rows);
  }
  const footer = `_Returned ${formatCount(data.rowCount)} rows${data.truncated ? " (truncated)" : ""} in ${String(data.durationMs)}ms._`;
  if (data.columns.length === 0 || data.rows.length === 0) {
    return footer;
  }
  const table = renderMarkdownTable(
    data.columns,
    data.rows.map((row) => data.columns.map((col) => formatScalar(row[col]))),
  );
  return `${table}\n\n${footer}`;
}
