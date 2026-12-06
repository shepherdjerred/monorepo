import type { BotCategory } from "#lib/edge/bots.ts";

export type EdgeFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type EdgeClientOptions = {
  readonly token: string;
  readonly baseUrl?: string | undefined;
  readonly fetch?: EdgeFetch | undefined;
};

export type EdgeZone = {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly planName: string;
  readonly accountId: string;
};

export type HttpSummaryDay = {
  readonly date: string;
  readonly requests: number;
  readonly cachedRequests: number;
  readonly cacheHitRatio: number;
  readonly pageViews: number;
  readonly bytes: number;
  readonly threats: number;
  readonly uniques: number;
};

export type HttpSummary = {
  readonly days: readonly HttpSummaryDay[];
  readonly totals: {
    readonly requests: number;
    readonly cachedRequests: number;
    readonly cacheHitRatio: number;
    readonly pageViews: number;
    readonly bytes: number;
    readonly threats: number;
    readonly uniques: number;
  };
};

export type TopHostEntry = {
  readonly host: string;
  readonly requests: number;
  readonly visits: number;
  readonly bytes: number;
};

export type TopPathEntry = {
  readonly path: string;
  readonly status: number;
  readonly cacheStatus: string;
  readonly requests: number;
  readonly bytes: number;
};

export type StatusBreakdownEntry = {
  readonly status: number;
  readonly cacheStatus: string;
  readonly requests: number;
  readonly bytes: number;
  readonly share: number;
};

export type BotTrafficEntry = {
  readonly botName: string;
  readonly category: BotCategory | "other";
  readonly userAgent: string;
  readonly status: number;
  readonly path?: string | undefined;
  readonly requests: number;
  readonly bytes: number;
};

export type BotCategorySummary = {
  readonly category: BotCategory | "other";
  readonly requests: number;
  readonly bytes: number;
};

export type BotTrafficResult = {
  readonly entries: readonly BotTrafficEntry[];
  readonly byCategory: readonly BotCategorySummary[];
};

export type BotSettings = {
  readonly ai_bots_protection: string | null;
  readonly ai_training: string | null;
  readonly crawler_protection: string | null;
  readonly content_bots_protection: string | null;
  readonly fight_mode: boolean | null;
  readonly enable_js: boolean | null;
};

export type RumSite = {
  readonly siteTag: string;
  readonly host: string | null;
  readonly zoneTag: string | null;
  readonly zoneName: string | null;
  readonly enabled: boolean;
  readonly autoInstall: boolean;
  readonly created: string | null;
};

export type RumPageloadEntry = {
  readonly siteTag: string;
  readonly requestHost: string;
  readonly pageloads: number;
  readonly visits: number;
};

export type RumWebVitalsEntry = {
  readonly siteTag: string;
  readonly samples: number;
  readonly lcpP75Ms: number | null;
  readonly inpP75Ms: number | null;
  readonly clsP75: number | null;
  readonly fcpP75Ms: number | null;
  readonly ttfbP75Ms: number | null;
};

export type RumAnalytics = {
  readonly pageloads: readonly RumPageloadEntry[];
  readonly webVitals: readonly RumWebVitalsEntry[];
};

export type DnsAnalyticsEntry = {
  readonly queryName: string;
  readonly queryType: string;
  readonly responseCode: string;
  readonly count: number;
};

export type R2OperationEntry = {
  readonly bucketName: string;
  readonly actionType: string;
  readonly actionStatus: string;
  readonly requests: number;
  readonly responseBytes: number;
};

export type R2StorageEntry = {
  readonly bucketName: string;
  readonly objectCount: number;
  readonly payloadSize: number;
  readonly metadataSize: number;
  readonly uploadCount: number;
};

export type R2BandwidthEntry = {
  readonly bucketName: string;
  readonly bytesDownload: number;
  readonly bytesUpload: number;
};

export type R2Analytics = {
  readonly operations: readonly R2OperationEntry[];
  readonly storage: readonly R2StorageEntry[];
  readonly bandwidth: readonly R2BandwidthEntry[];
};

export type SpeedMetricReport = {
  readonly performanceScore: number | null;
  readonly ttfbMs: number | null;
  readonly fcpMs: number | null;
  readonly lcpMs: number | null;
  readonly ttiMs: number | null;
  readonly tbtMs: number | null;
  readonly siMs: number | null;
  readonly cls: number | null;
  readonly state: string | null;
};

export type SpeedObservatoryPage = {
  readonly pageId: string | null;
  readonly url: string;
  readonly region: string | null;
  readonly scheduleEnabled: boolean;
  readonly latestTest: {
    readonly id: string;
    readonly date: string;
    readonly mobile: SpeedMetricReport | null;
    readonly desktop: SpeedMetricReport | null;
  } | null;
};
