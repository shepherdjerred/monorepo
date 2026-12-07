import type {
  AiReferralsOutput,
  OverviewOutput,
  PublicSite,
} from "@shepherdjerred/analytics/shared/contract.ts";
import type {
  BingCrawlIssue,
  BingCrawlStat,
  BingFeed,
  BingSite,
  BingTrafficStat,
} from "@shepherdjerred/ops-clients/web-insights/bing-client.ts";
import type { BotCategory } from "@shepherdjerred/ops-clients/web-insights/edge-bots.ts";
import type {
  BotTrafficResult,
  EdgeZone,
  HttpSummary,
  StatusBreakdownEntry,
} from "@shepherdjerred/ops-clients/web-insights/edge-types.ts";
import type {
  GscSite,
  GscSitemap,
  SearchAnalyticsQueryParams,
  SearchAnalyticsResponse,
} from "@shepherdjerred/ops-clients/web-insights/gsc-schemas.ts";
import type { SeoAuditOptions, SeoAuditResult } from "#lib/seo/audit.ts";

export type InsightsTarget = {
  readonly input: string;
  readonly host: string;
  readonly apexZone: string;
  readonly originUrl: string;
};

export type SectionResult<T> =
  | { readonly status: "ok"; readonly data: T }
  | { readonly status: "unavailable"; readonly reason: string }
  | { readonly status: "skipped"; readonly reason: string };

export type GscQueryRowSummary = {
  readonly query: string;
  readonly clicks: number;
  readonly impressions: number;
  readonly ctr: number;
  readonly position: number;
};

export type GscSectionData = {
  readonly siteUrl: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly clicks: number;
  readonly impressions: number;
  readonly ctr: number;
  readonly position: number;
  readonly topQueries: GscQueryRowSummary[];
  readonly strikingDistanceQueries: GscQueryRowSummary[];
  readonly sitemapsCount: number;
  readonly sitemaps: string[];
  readonly sitemapNotice: string | null;
};

export type BingSectionData = {
  readonly siteUrl: string;
  readonly clicks: number;
  readonly impressions: number;
  readonly latestCrawl: {
    readonly date: string;
    readonly inIndex: number;
    readonly crawledPages: number;
    readonly crawlErrors: number;
    readonly code4xx: number;
    readonly code5xx: number;
  } | null;
  readonly issuesCount: number;
  readonly topIssues: {
    readonly url: string;
    readonly httpCode: number;
    readonly issues: number;
  }[];
  readonly sitemapsCount: number;
  readonly sitemaps: string[];
  readonly sitemapNotice: string | null;
};

export type EdgeBotBreakdownRow = {
  readonly botName: string;
  readonly category: BotCategory | "other";
  readonly requests: number;
  readonly errors4xx: number;
  readonly errors5xx: number;
  readonly errorRatePct: number;
};

export type EdgeSectionData = {
  readonly zoneName: string;
  readonly host: string;
  readonly summaryDays: number;
  readonly adaptiveDays: number;
  readonly zoneRequests: number;
  readonly zoneUniques: number;
  readonly zoneCacheHitRatio: number;
  readonly hostStatuses: {
    readonly total: number;
    readonly status2xx: number;
    readonly status3xx: number;
    readonly status4xx: number;
    readonly status5xx: number;
  };
  readonly bots: EdgeBotBreakdownRow[];
  readonly aiSearchRequests: number;
  readonly aiTrainingRequests: number;
};

export type AnalyticsSectionData = {
  readonly siteKey: string;
  readonly hostname: string;
  readonly windowDays: number;
  readonly pageviewsWindow: number;
  readonly uniqueVisitorsWindow: number;
  readonly sessionsWindow: number;
  readonly p75LcpMs: number | null;
  readonly p75InpMs: number | null;
  readonly p75Cls: number | null;
  readonly rageclicks24h: number;
  readonly deadClicks24h: number;
  readonly exceptions24h: number;
  readonly topPages: {
    readonly pathname: string;
    readonly pageviews: number;
    readonly uniqueVisitors: number;
  }[];
  readonly aiReferrals: {
    readonly pageviews: number;
    readonly uniqueVisitors: number;
    readonly sessions: number;
    readonly sharePercent: number;
    readonly byProvider: {
      readonly provider: string;
      readonly label: string;
      readonly pageviews: number;
      readonly uniqueVisitors: number;
    }[];
  } | null;
  readonly aiReferralsUnavailableReason?: string | undefined;
};

export type SeoSectionData = {
  readonly urlsAudited: number;
  readonly urlsDiscovered: number;
  readonly errors: number;
  readonly warnings: number;
  readonly robotsSitemaps: string[];
  readonly searchBlocked: string[];
  readonly aiSearchBlocked: string[];
  readonly aiTrainingBlocked: string[];
  readonly llmsFound: boolean;
  readonly llmsLinksBroken: number;
  readonly ogImagesBroken: number;
  readonly jsonLdImagesBroken: number;
  readonly internalLinksBroken: number;
  readonly internalLinkRedirectChains: number;
  readonly topIssues: {
    readonly severity: "error" | "warning";
    readonly code: string;
    readonly message: string;
  }[];
};

export type InsightsReport = {
  readonly target: InsightsTarget;
  readonly days: number;
  readonly generatedAt: string;
  readonly highlights: string[];
  readonly gsc: SectionResult<GscSectionData>;
  readonly bing: SectionResult<BingSectionData>;
  readonly edge: SectionResult<EdgeSectionData>;
  readonly analytics: SectionResult<AnalyticsSectionData>;
  readonly seo: SectionResult<SeoSectionData>;
};

export type GscReportClient = {
  listSites: () => Promise<GscSite[]>;
  querySearchAnalytics: (
    siteUrl: string,
    params: SearchAnalyticsQueryParams,
  ) => Promise<SearchAnalyticsResponse>;
  listSitemaps: (siteUrl: string) => Promise<GscSitemap[]>;
};

export type BingReportClient = {
  getUserSites: () => Promise<BingSite[]>;
  getRankAndTrafficStats: (siteUrl: string) => Promise<BingTrafficStat[]>;
  getCrawlStats: (siteUrl: string) => Promise<BingCrawlStat[]>;
  getCrawlIssues: (siteUrl: string) => Promise<BingCrawlIssue[]>;
  getFeeds: (siteUrl: string) => Promise<BingFeed[]>;
};

export type EdgeReportClient = {
  resolveZone: (zoneOrId: string) => Promise<EdgeZone>;
  getHttpSummary: (
    zoneId: string,
    params: { readonly sinceDate: string; readonly untilDate: string },
  ) => Promise<HttpSummary>;
  getStatusBreakdown: (
    zoneId: string,
    params: {
      readonly sinceIso: string;
      readonly untilIso: string;
      readonly host?: string | undefined;
    },
  ) => Promise<readonly StatusBreakdownEntry[]>;
  getBotTraffic: (
    zoneId: string,
    params: {
      readonly sinceIso: string;
      readonly untilIso: string;
      readonly host?: string | undefined;
      readonly category: "ai-search" | "ai-training" | "search" | "all";
      readonly includePaths: boolean;
      readonly limit: number;
    },
  ) => Promise<BotTrafficResult>;
};

export type AnalyticsReportClient = {
  listSites: () => Promise<PublicSite[]>;
  getOverview: (days: number) => Promise<OverviewOutput>;
  getAiReferrals: (siteKey: string, days: number) => Promise<AiReferralsOutput>;
};

export type BuildInsightsReportDeps = {
  readonly gsc?: GscReportClient | undefined;
  readonly gscUnavailableReason?: string | undefined;
  readonly bing?: BingReportClient | undefined;
  readonly bingUnavailableReason?: string | undefined;
  readonly edge?: EdgeReportClient | undefined;
  readonly edgeUnavailableReason?: string | undefined;
  readonly analytics?: AnalyticsReportClient | undefined;
  readonly analyticsUnavailableReason?: string | undefined;
  readonly auditSiteImpl?:
    | ((options: SeoAuditOptions) => Promise<SeoAuditResult>)
    | undefined;
  readonly now?: () => Date;
};
