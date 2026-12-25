import { Chip, type DataTableColumn } from "@shepherdjerred/console-ui";
import { RouterLink } from "@shepherdjerred/console-client";
import type { FrictionHotspot, LiveEventItem } from "#shared/contract.ts";
import {
  createClsVitalColumn,
  createCoreVitalColumns,
} from "#client/components/table-columns.tsx";
import { formatInteger, formatMs, parseSelectorMeta } from "#client/format.ts";

export type SlowSiteRow = {
  readonly siteKey: string;
  readonly hostname: string;
  readonly p75LcpMs: number | null;
  readonly p75InpMs: number | null;
  readonly p75Cls: number | null;
  readonly pageviewsWindow: number;
};

export type EngagementRow = {
  readonly key: string;
  readonly siteKey: string;
  readonly pathname: string;
  readonly samples: number;
  readonly avgDwellMs: number | null;
  readonly avgScrollPct: number | null;
  readonly sampleSessionId: string | null;
};

function numericProperty(
  props: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): number | null {
  for (const key of keys) {
    const val = props[key];
    if (typeof val === "number" && Number.isFinite(val)) return val;
  }
  return null;
}

export function aggregateLowEngagement(
  events: readonly LiveEventItem[],
): EngagementRow[] {
  const buckets = new Map<
    string,
    {
      siteKey: string;
      pathname: string;
      samples: number;
      dwellSum: number;
      dwellCount: number;
      scrollSum: number;
      scrollCount: number;
      sampleSessionId: string | null;
    }
  >();

  for (const item of events) {
    const pathname = item.pathname ?? "/";
    const key = `${item.siteKey}\u0000${pathname}`;
    const entry = buckets.get(key) ?? {
      siteKey: item.siteKey,
      pathname,
      samples: 0,
      dwellSum: 0,
      dwellCount: 0,
      scrollSum: 0,
      scrollCount: 0,
      sampleSessionId: item.sessionId,
    };
    entry.samples += 1;
    const dwell = numericProperty(item.properties, [
      "dwell_ms",
      "dwellMs",
      "$prev_pageview_duration",
    ]);
    if (dwell !== null) {
      entry.dwellSum += dwell;
      entry.dwellCount += 1;
    }
    const scroll = numericProperty(item.properties, [
      "max_scroll_pct",
      "maxScrollPct",
      "$prev_pageview_max_scroll_percentage",
    ]);
    if (scroll !== null) {
      entry.scrollSum += scroll <= 1 && scroll > 0 ? scroll * 100 : scroll;
      entry.scrollCount += 1;
    }
    entry.sampleSessionId ??= item.sessionId;
    buckets.set(key, entry);
  }

  return [...buckets.values()]
    .map((entry) => ({
      key: `${entry.siteKey}:${entry.pathname}`,
      siteKey: entry.siteKey,
      pathname: entry.pathname,
      samples: entry.samples,
      avgDwellMs:
        entry.dwellCount > 0
          ? Math.round(entry.dwellSum / entry.dwellCount)
          : null,
      avgScrollPct:
        entry.scrollCount > 0
          ? Math.round(entry.scrollSum / entry.scrollCount)
          : null,
      sampleSessionId: entry.sampleSessionId,
    }))
    .sort((a, b) => {
      const scrollA = a.avgScrollPct ?? 100;
      const scrollB = b.avgScrollPct ?? 100;
      return scrollA === scrollB
        ? (a.avgDwellMs ?? Number.MAX_SAFE_INTEGER) -
            (b.avgDwellMs ?? Number.MAX_SAFE_INTEGER)
        : scrollA - scrollB;
    });
}

export const HOTSPOT_COLUMNS: readonly DataTableColumn<FrictionHotspot>[] = [
  {
    key: "siteKey",
    header: "Site",
    isRowHeader: true,
    render: (row) => <span className="ui-mono">{row.siteKey}</span>,
    sortValue: (row) => row.siteKey,
  },
  {
    key: "host",
    header: "Host",
    render: (row) => <span className="ui-mono">{row.host}</span>,
    sortValue: (row) => row.host,
  },
  {
    key: "pathname",
    header: "Path",
    render: (row) => (
      <span className="ui-mono ui-truncate" title={row.pathname}>
        {row.pathname}
      </span>
    ),
    sortValue: (row) => row.pathname,
  },
  {
    key: "selector",
    header: "Target (tag / role / track_id)",
    fill: true,
    render: (row) => {
      const meta = parseSelectorMeta(row.selector);
      return (
        <span className="an-inline-chips">
          {meta.tag === null ? null : <Chip label="tag" value={meta.tag} />}
          {meta.role === null ? null : <Chip label="role" value={meta.role} />}
          {meta.trackId === null ? null : (
            <Chip label="track_id" value={meta.trackId} severity="info" />
          )}
          <span className="ui-mono ui-muted ui-truncate" title={meta.raw}>
            {meta.raw}
          </span>
        </span>
      );
    },
    sortValue: (row) => row.selector,
  },
  {
    key: "rageclicks",
    header: "Rage",
    align: "right",
    render: (row) => (
      <span className="ui-mono">{formatInteger(row.rageclicks)}</span>
    ),
    sortValue: (row) => row.rageclicks,
  },
  {
    key: "deadClicks",
    header: "Dead",
    align: "right",
    render: (row) => (
      <span className="ui-mono">{formatInteger(row.deadClicks)}</span>
    ),
    sortValue: (row) => row.deadClicks,
  },
  {
    key: "totalFriction",
    header: "Total",
    align: "right",
    render: (row) => (
      <strong className="ui-mono">{formatInteger(row.totalFriction)}</strong>
    ),
    sortValue: (row) => row.totalFriction,
  },
  {
    key: "affectedSessions",
    header: "Sessions",
    align: "right",
    render: (row) => (
      <span className="ui-mono">{formatInteger(row.affectedSessions)}</span>
    ),
    sortValue: (row) => row.affectedSessions,
  },
  {
    key: "sampleSessionId",
    header: "Sample Session",
    render: (row) =>
      row.sampleSessionId === null ? (
        <span className="ui-muted">—</span>
      ) : (
        <RouterLink
          href={`/sessions/${encodeURIComponent(row.sampleSessionId)}`}
          className="an-link ui-mono"
        >
          {row.sampleSessionId.slice(0, 12)}
        </RouterLink>
      ),
  },
];

export const VITAL_COLUMNS: readonly DataTableColumn<SlowSiteRow>[] = [
  {
    key: "siteKey",
    header: "Site",
    isRowHeader: true,
    fill: true,
    render: (row) => (
      <span className="ui-mono" title={row.hostname}>
        {row.siteKey}
      </span>
    ),
    sortValue: (row) => row.siteKey,
  },
  ...createCoreVitalColumns<SlowSiteRow>(),
  createClsVitalColumn<SlowSiteRow>(),
];

export const ENGAGEMENT_COLUMNS: readonly DataTableColumn<EngagementRow>[] = [
  {
    key: "pathname",
    header: "Page",
    isRowHeader: true,
    fill: true,
    render: (row) => (
      <span
        className="ui-mono ui-truncate"
        title={`${row.siteKey}:${row.pathname}`}
      >
        {row.siteKey}:{row.pathname}
      </span>
    ),
    sortValue: (row) => `${row.siteKey}:${row.pathname}`,
  },
  {
    key: "avgScrollPct",
    header: "Avg Scroll",
    align: "right",
    render: (row) => (
      <span className="ui-mono">
        {row.avgScrollPct === null ? "—" : `${String(row.avgScrollPct)}%`}
      </span>
    ),
    sortValue: (row) => row.avgScrollPct,
  },
  {
    key: "avgDwellMs",
    header: "Avg Dwell",
    align: "right",
    render: (row) => (
      <span className="ui-mono">{formatMs(row.avgDwellMs)}</span>
    ),
    sortValue: (row) => row.avgDwellMs,
  },
  {
    key: "sampleSessionId",
    header: "Session",
    render: (row) =>
      row.sampleSessionId === null ? (
        <span className="ui-muted">—</span>
      ) : (
        <RouterLink
          href={`/sessions/${encodeURIComponent(row.sampleSessionId)}`}
          className="an-link ui-mono"
        >
          Inspect →
        </RouterLink>
      ),
  },
];
