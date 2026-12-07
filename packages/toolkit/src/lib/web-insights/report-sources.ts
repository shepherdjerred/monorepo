import type { PublicSite } from "@shepherdjerred/analytics/shared/contract.ts";
import { resolveBingSiteUrl } from "@shepherdjerred/ops-clients/web-insights/bing-client.ts";
import type { BotCategory } from "@shepherdjerred/ops-clients/web-insights/edge-bots.ts";
import type { BotTrafficResult } from "@shepherdjerred/ops-clients/web-insights/edge-types.ts";
import { resolveSiteUrl } from "@shepherdjerred/ops-clients/web-insights/gsc-client.ts";
import type {
  AnalyticsReportClient,
  AnalyticsSectionData,
  BingReportClient,
  BingSectionData,
  EdgeBotBreakdownRow,
  EdgeReportClient,
  EdgeSectionData,
  GscQueryRowSummary,
  GscReportClient,
  GscSectionData,
  InsightsTarget,
  SectionResult,
} from "./report-types.ts";

function formatUtcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function shiftUtcDays(date: Date, deltaDays: number): Date {
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate() + deltaDays,
    ),
  );
}

export async function fetchGscSection(params: {
  target: InsightsTarget;
  days: number;
  now: Date;
  client: GscReportClient | undefined;
  unavailableReason: string | undefined;
}): Promise<SectionResult<GscSectionData>> {
  if (params.client === undefined) {
    return {
      status: "unavailable",
      reason: params.unavailableReason ?? "GSC client not configured",
    };
  }
  const sites = await params.client.listSites();
  let siteUrl: string;
  let scopedToSubdomain = false;
  try {
    siteUrl = resolveSiteUrl(params.target.host, sites);
  } catch {
    if (params.target.host === params.target.apexZone) {
      throw new Error(
        `Site "${params.target.host}" is not verified in Google Search Console.`,
      );
    }
    siteUrl = resolveSiteUrl(params.target.apexZone, sites);
    scopedToSubdomain = siteUrl.startsWith("sc-domain:");
  }

  const endAnchor = shiftUtcDays(params.now, -2);
  const startAnchor = shiftUtcDays(endAnchor, -(params.days - 1));
  const startDate = formatUtcDate(startAnchor);
  const endDate = formatUtcDate(endAnchor);

  const dimensionFilterGroups = scopedToSubdomain
    ? [
        {
          filters: [
            {
              dimension: "page" as const,
              operator: "contains" as const,
              expression: `https://${params.target.host}/`,
            },
          ],
        },
      ]
    : undefined;

  const [totalsResp, queryResp, sitemaps] = await Promise.all([
    params.client.querySearchAnalytics(siteUrl, {
      startDate,
      endDate,
      dimensionFilterGroups,
    }),
    params.client.querySearchAnalytics(siteUrl, {
      startDate,
      endDate,
      dimensions: ["query"],
      dimensionFilterGroups,
      rowLimit: 100,
    }),
    params.client.listSitemaps(siteUrl),
  ]);

  const totalsRow = totalsResp.rows[0];
  const queryRows: GscQueryRowSummary[] = queryResp.rows.map((row) => ({
    query: row.keys?.[0] ?? "",
    clicks: row.clicks,
    impressions: row.impressions,
    ctr: row.ctr,
    position: row.position,
  }));

  const topQueries = [...queryRows]
    .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)
    .slice(0, 10);

  const strikingDistanceQueries = queryRows
    .filter((row) => row.position >= 5 && row.position <= 20 && row.ctr < 0.03)
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, 10);

  return {
    status: "ok",
    data: {
      siteUrl,
      startDate,
      endDate,
      clicks: totalsRow?.clicks ?? 0,
      impressions: totalsRow?.impressions ?? 0,
      ctr: totalsRow?.ctr ?? 0,
      position: totalsRow?.position ?? 0,
      topQueries,
      strikingDistanceQueries,
      sitemapsCount: sitemaps.length,
      sitemaps: sitemaps.map((s) => s.path),
      sitemapNotice: null,
    },
  };
}

export async function fetchBingSection(params: {
  target: InsightsTarget;
  days: number;
  now: Date;
  client: BingReportClient | undefined;
  unavailableReason: string | undefined;
}): Promise<SectionResult<BingSectionData>> {
  if (params.client === undefined) {
    return {
      status: "unavailable",
      reason: params.unavailableReason ?? "Bing client not configured",
    };
  }
  const sites = await params.client.getUserSites();
  let siteUrl: string;
  try {
    siteUrl = resolveBingSiteUrl(params.target.host, sites);
  } catch {
    return {
      status: "unavailable",
      reason: `"${params.target.host}" is not a registered Bing Webmaster property`,
    };
  }

  const [traffic, crawl, issues, feeds] = await Promise.all([
    params.client.getRankAndTrafficStats(siteUrl),
    params.client.getCrawlStats(siteUrl),
    params.client.getCrawlIssues(siteUrl),
    params.client.getFeeds(siteUrl),
  ]);

  const cutoffDate = formatUtcDate(shiftUtcDays(params.now, -params.days));
  const recentTraffic = traffic.filter((row) => row.date >= cutoffDate);
  const clicks = recentTraffic.reduce((sum, row) => sum + row.clicks, 0);
  const impressions = recentTraffic.reduce(
    (sum, row) => sum + row.impressions,
    0,
  );

  const sortedCrawl = [...crawl].sort((a, b) => b.date.localeCompare(a.date));
  const latest = sortedCrawl[0];

  return {
    status: "ok",
    data: {
      siteUrl,
      clicks,
      impressions,
      latestCrawl:
        latest === undefined
          ? null
          : {
              date: latest.date,
              inIndex: latest.inIndex,
              crawledPages: latest.crawledPages,
              crawlErrors: latest.crawlErrors,
              code4xx: latest.code4xx ?? 0,
              code5xx: latest.code5xx ?? 0,
            },
      issuesCount: issues.length,
      topIssues: issues.slice(0, 10).map((issue) => ({
        url: issue.url,
        httpCode: issue.httpCode,
        issues: issue.issues,
      })),
      sitemapsCount: feeds.length,
      sitemaps: feeds.map((feed) => feed.url),
      sitemapNotice: null,
    },
  };
}

function summarizeEdgeBots(botResult: BotTrafficResult): {
  rows: EdgeBotBreakdownRow[];
  aiSearchRequests: number;
  aiTrainingRequests: number;
} {
  const byBot = new Map<
    string,
    {
      category: BotCategory | "other";
      requests: number;
      errors4xx: number;
      errors5xx: number;
    }
  >();

  for (const entry of botResult.entries) {
    const current = byBot.get(entry.botName) ?? {
      category: entry.category,
      requests: 0,
      errors4xx: 0,
      errors5xx: 0,
    };
    current.requests += entry.requests;
    if (entry.status >= 400 && entry.status < 500) {
      current.errors4xx += entry.requests;
    } else if (entry.status >= 500) {
      current.errors5xx += entry.requests;
    }
    byBot.set(entry.botName, current);
  }

  const rows: EdgeBotBreakdownRow[] = [...byBot.entries()]
    .map(([botName, stats]) => ({
      botName,
      category: stats.category,
      requests: stats.requests,
      errors4xx: stats.errors4xx,
      errors5xx: stats.errors5xx,
      errorRatePct:
        stats.requests > 0
          ? Number(
              (
                ((stats.errors4xx + stats.errors5xx) / stats.requests) *
                100
              ).toFixed(2),
            )
          : 0,
    }))
    .sort((a, b) => b.requests - a.requests);

  let aiSearchRequests = 0;
  let aiTrainingRequests = 0;
  for (const row of rows) {
    if (row.category === "ai-search") {
      aiSearchRequests += row.requests;
    } else if (row.category === "ai-training") {
      aiTrainingRequests += row.requests;
    }
  }

  return { rows, aiSearchRequests, aiTrainingRequests };
}

export async function fetchEdgeSection(params: {
  target: InsightsTarget;
  days: number;
  now: Date;
  client: EdgeReportClient | undefined;
  unavailableReason: string | undefined;
}): Promise<SectionResult<EdgeSectionData>> {
  if (params.client === undefined) {
    return {
      status: "unavailable",
      reason:
        params.unavailableReason ?? "Cloudflare Edge client not configured",
    };
  }

  const zone = await params.client.resolveZone(params.target.apexZone);
  const summaryDays = Math.min(params.days, 30);
  const adaptiveDays = Math.min(params.days, 7);
  const untilDate = formatUtcDate(params.now);
  const sinceDate = formatUtcDate(shiftUtcDays(params.now, -summaryDays));
  const untilIso = params.now.toISOString();
  const sinceIso = new Date(
    params.now.getTime() - adaptiveDays * 86_400_000,
  ).toISOString();

  const [summary, statuses, botTraffic] = await Promise.all([
    params.client.getHttpSummary(zone.id, { sinceDate, untilDate }),
    params.client.getStatusBreakdown(zone.id, {
      sinceIso,
      untilIso,
      host: params.target.host,
    }),
    params.client.getBotTraffic(zone.id, {
      sinceIso,
      untilIso,
      host: params.target.host,
      category: "all",
      includePaths: false,
      limit: 200,
    }),
  ]);

  let total = 0;
  let status2xx = 0;
  let status3xx = 0;
  let status4xx = 0;
  let status5xx = 0;
  for (const entry of statuses) {
    total += entry.requests;
    if (entry.status >= 200 && entry.status < 300) {
      status2xx += entry.requests;
    } else if (entry.status >= 300 && entry.status < 400) {
      status3xx += entry.requests;
    } else if (entry.status >= 400 && entry.status < 500) {
      status4xx += entry.requests;
    } else if (entry.status >= 500) {
      status5xx += entry.requests;
    }
  }

  const botSummary = summarizeEdgeBots(botTraffic);

  return {
    status: "ok",
    data: {
      zoneName: zone.name,
      host: params.target.host,
      summaryDays,
      adaptiveDays,
      zoneRequests: summary.totals.requests,
      zoneUniques: summary.totals.uniques,
      zoneCacheHitRatio: summary.totals.cacheHitRatio,
      hostStatuses: { total, status2xx, status3xx, status4xx, status5xx },
      bots: botSummary.rows,
      aiSearchRequests: botSummary.aiSearchRequests,
      aiTrainingRequests: botSummary.aiTrainingRequests,
    },
  };
}

function matchAnalyticsSite(
  host: string,
  sites: readonly PublicSite[],
): PublicSite | undefined {
  const lowered = host.toLowerCase();
  return sites.find(
    (site) =>
      site.hostname.toLowerCase() === lowered ||
      site.siteKey.toLowerCase() === lowered ||
      site.aliases.some((alias) => alias.toLowerCase() === lowered),
  );
}

function buildAnalyticsSiteSectionData(params: {
  matched: PublicSite;
  overview: Awaited<ReturnType<AnalyticsReportClient["getOverview"]>>;
  aiReferrals: Awaited<
    ReturnType<AnalyticsReportClient["getAiReferrals"]>
  > | null;
  aiReferralsUnavailableReason?: string | undefined;
}): AnalyticsSectionData {
  const { matched, overview, aiReferrals, aiReferralsUnavailableReason } =
    params;
  const siteRow = overview.sites.find((row) => row.siteKey === matched.siteKey);
  const topPages = overview.topPages
    .filter((page) => page.siteKey === matched.siteKey)
    .slice(0, 10)
    .map((page) => ({
      pathname: page.pathname,
      pageviews: page.pageviews,
      uniqueVisitors: page.uniqueVisitors,
    }));

  return {
    siteKey: matched.siteKey,
    hostname: matched.hostname,
    windowDays: overview.windowDays,
    pageviewsWindow: siteRow?.pageviewsWindow ?? 0,
    uniqueVisitorsWindow: siteRow?.uniqueVisitorsWindow ?? 0,
    sessionsWindow: siteRow?.sessionsWindow ?? 0,
    p75LcpMs: siteRow?.p75LcpMs ?? null,
    p75InpMs: siteRow?.p75InpMs ?? null,
    p75Cls: siteRow?.p75Cls ?? null,
    rageclicks24h: siteRow?.rageclicks24h ?? 0,
    deadClicks24h: siteRow?.deadClicks24h ?? 0,
    exceptions24h: siteRow?.exceptions24h ?? 0,
    topPages,
    aiReferrals:
      aiReferrals === null
        ? null
        : {
            pageviews: aiReferrals.summary.pageviews,
            uniqueVisitors: aiReferrals.summary.uniqueVisitors,
            sessions: aiReferrals.summary.sessions,
            sharePercent: aiReferrals.summary.sharePercent,
            byProvider: aiReferrals.byProvider.map((p) => ({
              provider: p.provider,
              label: p.label,
              pageviews: p.pageviews,
              uniqueVisitors: p.uniqueVisitors,
            })),
          },
    aiReferralsUnavailableReason,
  };
}

export async function fetchAnalyticsSection(params: {
  target: InsightsTarget;
  days: number;
  client: AnalyticsReportClient | undefined;
  unavailableReason: string | undefined;
}): Promise<SectionResult<AnalyticsSectionData>> {
  if (params.client === undefined) {
    return {
      status: "unavailable",
      reason: params.unavailableReason ?? "Analytics client not configured",
    };
  }

  const sites = await params.client.listSites();
  const matched = matchAnalyticsSite(params.target.host, sites);
  if (matched === undefined) {
    return {
      status: "unavailable",
      reason: `"${params.target.host}" is not registered in first-party Analytics`,
    };
  }

  const overviewDays = Math.min(params.days, 90);
  const [overviewRes, aiRefRes] = await Promise.allSettled([
    params.client.getOverview(overviewDays),
    params.client.getAiReferrals(matched.siteKey, params.days),
  ]);

  if (overviewRes.status === "rejected") {
    throw overviewRes.reason;
  }

  const aiReferrals = aiRefRes.status === "fulfilled" ? aiRefRes.value : null;
  const aiReferralsUnavailableReason =
    aiRefRes.status === "rejected"
      ? aiRefRes.reason instanceof Error
        ? aiRefRes.reason.message
        : String(aiRefRes.reason)
      : undefined;

  return {
    status: "ok",
    data: buildAnalyticsSiteSectionData({
      matched,
      overview: overviewRes.value,
      aiReferrals,
      aiReferralsUnavailableReason,
    }),
  };
}
