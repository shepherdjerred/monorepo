import type { z } from "zod";
import { classifyBotUserAgent } from "./edge-bots.ts";
import type { BotCategory } from "./edge-bots.ts";
import type {
  BotTrafficGqlDataSchema,
  CloudflareSpeedPageRawSchema,
  HttpSummaryGqlDataSchema,
  R2AnalyticsGqlDataSchema,
  RumAnalyticsGqlDataSchema,
} from "./edge-schemas.ts";
import type {
  BotCategorySummary,
  BotTrafficEntry,
  BotTrafficResult,
  HttpSummary,
  HttpSummaryDay,
  R2Analytics,
  RumAnalytics,
  SpeedMetricReport,
  SpeedObservatoryPage,
} from "./edge-types.ts";

export const HTTP_SUMMARY_QUERY = `
  query EdgeHttpSummary($zoneTag: String!, $sinceDate: Date!, $untilDate: Date!) {
    viewer {
      zones(filter: { zoneTag: $zoneTag }) {
        httpRequests1dGroups(
          limit: 90
          filter: { date_geq: $sinceDate, date_leq: $untilDate }
          orderBy: [date_ASC]
        ) {
          dimensions { date }
          sum { requests cachedRequests pageViews bytes threats }
          uniq { uniques }
        }
      }
    }
  }
`;

export const TOP_HOSTS_QUERY = `
  query EdgeTopHosts($zoneTag: String!, $filter: ZoneHttpRequestsAdaptiveGroupsFilter_InputObject!, $limit: Int!) {
    viewer {
      zones(filter: { zoneTag: $zoneTag }) {
        httpRequestsAdaptiveGroups(limit: $limit, filter: $filter, orderBy: [count_DESC]) {
          count
          dimensions { clientRequestHTTPHost }
          sum { edgeResponseBytes visits }
        }
      }
    }
  }
`;

export const TOP_PATHS_QUERY = `
  query EdgeTopPaths($zoneTag: String!, $filter: ZoneHttpRequestsAdaptiveGroupsFilter_InputObject!, $limit: Int!) {
    viewer {
      zones(filter: { zoneTag: $zoneTag }) {
        httpRequestsAdaptiveGroups(limit: $limit, filter: $filter, orderBy: [count_DESC]) {
          count
          dimensions { clientRequestPath edgeResponseStatus cacheStatus }
          sum { edgeResponseBytes }
        }
      }
    }
  }
`;

export const STATUS_BREAKDOWN_QUERY = `
  query EdgeStatusBreakdown($zoneTag: String!, $filter: ZoneHttpRequestsAdaptiveGroupsFilter_InputObject!) {
    viewer {
      zones(filter: { zoneTag: $zoneTag }) {
        httpRequestsAdaptiveGroups(limit: 100, filter: $filter, orderBy: [count_DESC]) {
          count
          dimensions { edgeResponseStatus cacheStatus }
          sum { edgeResponseBytes }
        }
      }
    }
  }
`;

export function buildBotTrafficQuery(includePaths: boolean): string {
  const pathDimension = includePaths ? " clientRequestPath" : "";
  return `
    query EdgeBotTraffic($zoneTag: String!, $filter: ZoneHttpRequestsAdaptiveGroupsFilter_InputObject!, $limit: Int!) {
      viewer {
        zones(filter: { zoneTag: $zoneTag }) {
          httpRequestsAdaptiveGroups(limit: $limit, filter: $filter, orderBy: [count_DESC]) {
            count
            dimensions { userAgent edgeResponseStatus${pathDimension} }
            sum { edgeResponseBytes }
          }
        }
      }
    }
  `;
}

const ADAPTIVE_FILTER_SUFFIX = "AdaptiveGroupsFilter_InputObject";
const RUM_PAGELOAD_FILTER_TYPE = `AccountRumPageloadEvents${ADAPTIVE_FILTER_SUFFIX}`;
const RUM_VITALS_FILTER_TYPE = `AccountRumWebVitalsEvents${ADAPTIVE_FILTER_SUFFIX}`;
const R2_OPS_FILTER_TYPE = `AccountR2Operations${ADAPTIVE_FILTER_SUFFIX}`;
const R2_STORAGE_FILTER_TYPE = `AccountR2Storage${ADAPTIVE_FILTER_SUFFIX}`;
const R2_BW_FILTER_TYPE = `AccountR2BandwidthUsage${ADAPTIVE_FILTER_SUFFIX}`;

export const RUM_ANALYTICS_QUERY = `
  query EdgeRumAnalytics(
    $accountTag: String!
    $pageloadFilter: ${RUM_PAGELOAD_FILTER_TYPE}!
    $vitalsFilter: ${RUM_VITALS_FILTER_TYPE}!
  ) {
    viewer {
      accounts(filter: { accountTag: $accountTag }) {
        rumPageloadEventsAdaptiveGroups(limit: 50, filter: $pageloadFilter, orderBy: [sum_visits_DESC]) {
          count
          dimensions { siteTag requestHost }
          sum { visits }
        }
        rumWebVitalsEventsAdaptiveGroups(limit: 50, filter: $vitalsFilter) {
          count
          dimensions { siteTag }
          quantiles {
            largestContentfulPaintP75
            interactionToNextPaintP75
            cumulativeLayoutShiftP75
            firstContentfulPaintP75
            timeToFirstByteP75
          }
        }
      }
    }
  }
`;

export const DNS_ANALYTICS_QUERY = `
  query EdgeDnsAnalytics($zoneTag: String!, $filter: ZoneDnsAnalyticsAdaptiveGroupsFilter_InputObject!, $limit: Int!) {
    viewer {
      zones(filter: { zoneTag: $zoneTag }) {
        dnsAnalyticsAdaptiveGroups(limit: $limit, filter: $filter, orderBy: [count_DESC]) {
          count
          dimensions { queryName queryType responseCode }
        }
      }
    }
  }
`;

export const R2_ANALYTICS_GROUP_LIMIT = 100;
export const R2_ANALYTICS_OPERATION_LIMIT = 10_000;

export const R2_ANALYTICS_QUERY = `
  query EdgeR2Analytics(
    $accountTag: String!
    $opsLimit: Int!
    $opsFilter: ${R2_OPS_FILTER_TYPE}!
    $storageFilter: ${R2_STORAGE_FILTER_TYPE}!
    $bwFilter: ${R2_BW_FILTER_TYPE}!
  ) {
    viewer {
      accounts(filter: { accountTag: $accountTag }) {
        r2OperationsAdaptiveGroups(limit: $opsLimit, filter: $opsFilter, orderBy: [sum_requests_DESC]) {
          dimensions { bucketName actionType actionStatus }
          sum { requests responseBytes }
        }
        r2StorageAdaptiveGroups(limit: ${String(R2_ANALYTICS_GROUP_LIMIT)}, filter: $storageFilter, orderBy: [max_payloadSize_DESC]) {
          dimensions { bucketName }
          max { objectCount payloadSize metadataSize uploadCount }
        }
        r2BandwidthUsageAdaptiveGroups(limit: 100, filter: $bwFilter) {
          dimensions { bucketName }
          sum { bytesDownload bytesUpload }
        }
      }
    }
  }
`;

/**
 * Cloudflare RUM timing quantiles (LCP, INP, FCP, TTFB) are returned in
 * microseconds, with negative values (e.g. -1) indicating unavailable data.
 */
export function normalizeRumDurationMs(
  rawMicros: number | null | undefined,
): number | null {
  return rawMicros === undefined || rawMicros === null || rawMicros < 0
    ? null
    : Math.round(rawMicros / 10) / 100;
}

export function normalizeRumScore(
  rawScore: number | null | undefined,
): number | null {
  return rawScore === undefined || rawScore === null || rawScore < 0
    ? null
    : Math.round(rawScore * 10_000) / 10_000;
}

export function buildStatusFilterClause(
  statusFilter: string | undefined,
): Record<string, number> {
  if (statusFilter === undefined) {
    return {};
  }
  const normalized = statusFilter.trim().toLowerCase();
  const classMatch = /^([1-5])xx$/u.exec(normalized);
  if (classMatch !== null) {
    const century = Number.parseInt(classMatch[1] ?? "0", 10) * 100;
    return {
      edgeResponseStatus_geq: century,
      edgeResponseStatus_lt: century + 100,
    };
  }
  if (/^\d{3}$/u.test(normalized)) {
    const code = Number.parseInt(normalized, 10);
    if (code >= 100 && code <= 599) {
      return { edgeResponseStatus: code };
    }
  }
  throw new Error(
    `Invalid status filter: ${statusFilter}. Expected 2xx, 3xx, 4xx, 5xx, or a 3-digit HTTP status code (e.g. 404, 530).`,
  );
}

export function mapHttpSummary(
  data: z.infer<typeof HttpSummaryGqlDataSchema>,
): HttpSummary {
  const groups = data.viewer.zones[0]?.httpRequests1dGroups ?? [];
  const days: HttpSummaryDay[] = groups.map((group) => ({
    date: group.dimensions.date,
    requests: group.sum.requests,
    cachedRequests: group.sum.cachedRequests,
    cacheHitRatio:
      group.sum.requests > 0
        ? group.sum.cachedRequests / group.sum.requests
        : 0,
    pageViews: group.sum.pageViews,
    bytes: group.sum.bytes,
    threats: group.sum.threats,
    uniques: group.uniq.uniques,
  }));
  const requests = days.reduce((acc, day) => acc + day.requests, 0);
  const cachedRequests = days.reduce((acc, day) => acc + day.cachedRequests, 0);
  return {
    days,
    totals: {
      requests,
      cachedRequests,
      cacheHitRatio: requests > 0 ? cachedRequests / requests : 0,
      pageViews: days.reduce((acc, day) => acc + day.pageViews, 0),
      bytes: days.reduce((acc, day) => acc + day.bytes, 0),
      threats: days.reduce((acc, day) => acc + day.threats, 0),
      uniques: days.reduce((acc, day) => acc + day.uniques, 0),
    },
  };
}

export function mapBotTraffic(
  data: z.infer<typeof BotTrafficGqlDataSchema>,
): BotTrafficResult {
  const groups = data.viewer.zones[0]?.httpRequestsAdaptiveGroups ?? [];
  const entries: BotTrafficEntry[] = groups.map((group) => {
    const classified = classifyBotUserAgent(group.dimensions.userAgent);
    return {
      botName: classified.botName,
      category: classified.category,
      userAgent: group.dimensions.userAgent,
      status: group.dimensions.edgeResponseStatus,
      ...(group.dimensions.clientRequestPath === undefined
        ? {}
        : { path: group.dimensions.clientRequestPath }),
      requests: group.count,
      bytes: group.sum.edgeResponseBytes,
    };
  });

  const totalsMap = new Map<
    BotCategory | "other",
    { requests: number; bytes: number }
  >();
  for (const entry of entries) {
    const existing = totalsMap.get(entry.category) ?? {
      requests: 0,
      bytes: 0,
    };
    totalsMap.set(entry.category, {
      requests: existing.requests + entry.requests,
      bytes: existing.bytes + entry.bytes,
    });
  }
  const byCategory: BotCategorySummary[] = [...totalsMap.entries()]
    .map(([category, totals]) => ({
      category,
      requests: totals.requests,
      bytes: totals.bytes,
    }))
    .sort((a, b) => b.requests - a.requests);

  return { entries, byCategory };
}

export function mapRumAnalytics(
  data: z.infer<typeof RumAnalyticsGqlDataSchema>,
): RumAnalytics {
  const account = data.viewer.accounts[0];
  return {
    pageloads: (account?.rumPageloadEventsAdaptiveGroups ?? []).map(
      (group) => ({
        siteTag: group.dimensions.siteTag,
        requestHost: group.dimensions.requestHost,
        pageloads: group.count,
        visits: group.sum.visits,
      }),
    ),
    webVitals: (account?.rumWebVitalsEventsAdaptiveGroups ?? []).map(
      (group) => ({
        siteTag: group.dimensions.siteTag,
        samples: group.count,
        lcpP75Ms: normalizeRumDurationMs(
          group.quantiles.largestContentfulPaintP75,
        ),
        inpP75Ms: normalizeRumDurationMs(
          group.quantiles.interactionToNextPaintP75,
        ),
        clsP75: normalizeRumScore(group.quantiles.cumulativeLayoutShiftP75),
        fcpP75Ms: normalizeRumDurationMs(
          group.quantiles.firstContentfulPaintP75,
        ),
        ttfbP75Ms: normalizeRumDurationMs(group.quantiles.timeToFirstByteP75),
      }),
    ),
  };
}

export function mapR2Analytics(
  data: z.infer<typeof R2AnalyticsGqlDataSchema>,
): R2Analytics {
  const account = data.viewer.accounts[0];
  return {
    operations: (account?.r2OperationsAdaptiveGroups ?? []).map((group) => ({
      bucketName: group.dimensions.bucketName,
      actionType: group.dimensions.actionType,
      actionStatus: group.dimensions.actionStatus,
      requests: group.sum.requests,
      responseBytes: group.sum.responseBytes,
    })),
    storage: (account?.r2StorageAdaptiveGroups ?? []).map((group) => ({
      bucketName: group.dimensions.bucketName,
      objectCount: group.max.objectCount,
      payloadSize: group.max.payloadSize,
      metadataSize: group.max.metadataSize,
      uploadCount: group.max.uploadCount,
    })),
    bandwidth: (account?.r2BandwidthUsageAdaptiveGroups ?? []).map((group) => ({
      bucketName: group.dimensions.bucketName,
      bytesDownload: group.sum.bytesDownload,
      bytesUpload: group.sum.bytesUpload,
    })),
  };
}

function mapSpeedReport(
  raw: z.infer<
    typeof CloudflareSpeedPageRawSchema
  >["tests"][number]["mobileReport"],
): SpeedMetricReport | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  return {
    performanceScore: raw.performanceScore ?? null,
    ttfbMs: raw.ttfb ?? null,
    fcpMs: raw.fcp ?? null,
    lcpMs: raw.lcp ?? null,
    ttiMs: raw.tti ?? null,
    tbtMs: raw.tbt ?? null,
    siMs: raw.si ?? null,
    cls: raw.cls ?? null,
    state: raw.state ?? null,
  };
}

export function mapSpeedObservatoryPage(
  page: z.infer<typeof CloudflareSpeedPageRawSchema>,
): SpeedObservatoryPage {
  const latest = page.tests[0];
  return {
    pageId: page.pageId ?? null,
    url: page.url,
    region: page.region?.label ?? page.region?.value ?? null,
    scheduleEnabled: page.scheduleEnabled ?? false,
    latestTest:
      latest === undefined
        ? null
        : {
            id: latest.id,
            date: latest.date,
            mobile: mapSpeedReport(latest.mobileReport),
            desktop: mapSpeedReport(latest.desktopReport),
          },
  };
}
