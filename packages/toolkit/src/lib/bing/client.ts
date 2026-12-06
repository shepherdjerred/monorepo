import { z } from "zod";
import { matchVerifiedSiteUrl } from "#lib/web-insights/site-match.ts";

const BING_API_BASE = "https://ssl.bing.com/webmaster/api.svc/json";

export type BingClientOptions = {
  readonly apiKey: string;
  readonly fetchImpl?: typeof fetch | undefined;
};

const RawBingSiteSchema = z.looseObject({
  Url: z.string().min(1),
  IsVerified: z.boolean().default(false),
  AuthenticationCode: z.string().optional(),
  DnsVerificationCode: z.string().optional(),
});

const RawBingQueryStatSchema = z.looseObject({
  Query: z.string(),
  Date: z.string(),
  Clicks: z.number(),
  Impressions: z.number(),
  AvgClickPosition: z.number().default(0),
  AvgImpressionPosition: z.number().default(0),
});

const RawBingPageStatSchema = z.looseObject({
  Query: z.string().optional(),
  Url: z.string().optional(),
  Date: z.string(),
  Clicks: z.number(),
  Impressions: z.number(),
  AvgClickPosition: z.number().default(0),
  AvgImpressionPosition: z.number().default(0),
});

const RawBingTrafficStatSchema = z.looseObject({
  Date: z.string(),
  Clicks: z.number(),
  Impressions: z.number(),
});

const RawBingCrawlStatSchema = z.looseObject({
  Date: z.string(),
  CrawledPages: z.number().default(0),
  CrawlErrors: z.number().default(0),
  InIndex: z.number().default(0),
  InLinks: z.number().default(0),
  Code2xx: z.number().optional(),
  Code301: z.number().optional(),
  Code302: z.number().optional(),
  Code4xx: z.number().optional(),
  Code5xx: z.number().optional(),
  BlockedByRobotsTxt: z.number().optional(),
  ConnectionTimeout: z.number().optional(),
  ContainsMalware: z.number().optional(),
  DnsFailures: z.number().optional(),
  AllOtherCodes: z.number().optional(),
});

const RawBingCrawlIssueSchema = z.looseObject({
  Url: z.string(),
  HttpCode: z.number().default(0),
  Issues: z.number().default(0),
  InLinks: z.number().default(0),
  LastCrawled: z.string().nullable().optional(),
  Discovered: z.string().nullable().optional(),
});

const RawBingFeedSchema = z.looseObject({
  Url: z.string(),
  Type: z.string().nullable().optional(),
  Status: z.string().nullable().optional(),
  Submitted: z.string().nullable().optional(),
  LastCrawled: z.string().nullable().optional(),
  UrlCount: z.number().default(0),
  FileSize: z.number().default(0),
  Compressed: z.boolean().default(false),
});

const RawBingUrlInfoSchema = z.looseObject({
  Url: z.string(),
  HttpStatus: z.number().default(0),
  IsPage: z.boolean().default(false),
  TotalChildUrlCount: z.number().default(0),
  AnchorCount: z.number().default(0),
  DiscoveryDate: z.string().nullable().optional(),
  LastCrawledDate: z.string().nullable().optional(),
  DocumentSize: z.number().default(0),
});

export type BingSite = {
  readonly url: string;
  readonly isVerified: boolean;
};

export type BingQueryStat = {
  readonly query: string;
  readonly date: string;
  readonly clicks: number;
  readonly impressions: number;
  readonly avgClickPosition: number;
  readonly avgImpressionPosition: number;
};

export type BingPageStat = {
  readonly page: string;
  readonly date: string;
  readonly clicks: number;
  readonly impressions: number;
  readonly avgClickPosition: number;
  readonly avgImpressionPosition: number;
};

export type BingTrafficStat = {
  readonly date: string;
  readonly clicks: number;
  readonly impressions: number;
};

export type BingCrawlStat = {
  readonly date: string;
  readonly crawledPages: number;
  readonly crawlErrors: number;
  readonly inIndex: number;
  readonly inLinks: number;
  readonly code2xx?: number | undefined;
  readonly code301?: number | undefined;
  readonly code302?: number | undefined;
  readonly code4xx?: number | undefined;
  readonly code5xx?: number | undefined;
  readonly blockedByRobotsTxt?: number | undefined;
};

export type BingCrawlIssue = {
  readonly url: string;
  readonly httpCode: number;
  readonly issues: number;
  readonly inLinks: number;
  readonly lastCrawled?: string | undefined;
  readonly discovered?: string | undefined;
};

export type BingFeed = {
  readonly url: string;
  readonly type?: string | undefined;
  readonly status?: string | undefined;
  readonly submitted?: string | undefined;
  readonly lastCrawled?: string | undefined;
  readonly urlCount: number;
  readonly fileSize: number;
  readonly compressed: boolean;
};

export type BingUrlInfo = {
  readonly url: string;
  readonly httpStatus: number;
  readonly isPage: boolean;
  readonly totalChildUrlCount: number;
  readonly anchorCount: number;
  readonly discoveryDate?: string | undefined;
  readonly lastCrawledDate?: string | undefined;
  readonly documentSize: number;
};

const APIKEY_PARAM_PATTERN = /([?&]apikey=)[^&\s"'<>]+/gi;

export function sanitizeBingText(input: string, apiKey?: string): string {
  let sanitized = input.replaceAll(APIKEY_PARAM_PATTERN, "$1REDACTED");
  if (apiKey !== undefined && apiKey.length > 0) {
    sanitized = sanitized.split(apiKey).join("REDACTED");
    const encoded = encodeURIComponent(apiKey);
    if (encoded !== apiKey) {
      sanitized = sanitized.split(encoded).join("REDACTED");
    }
  }
  return sanitized;
}

const BING_DATE_PATTERN = /^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/u;
const ISO_DATE_PREFIX_PATTERN = /^(\d{4}-\d{2}-\d{2})(?:$|T)/u;

export function parseBingDate(raw: string): string {
  const trimmed = raw.trim();
  const wcfMatch = BING_DATE_PATTERN.exec(trimmed);
  if (wcfMatch !== null) {
    const ms = Number(wcfMatch[1]);
    if (!Number.isFinite(ms)) {
      throw new TypeError(`Invalid Bing timestamp: "${raw}".`);
    }
    return new Date(ms).toISOString().slice(0, 10);
  }
  const isoMatch = ISO_DATE_PREFIX_PATTERN.exec(trimmed);
  if (isoMatch?.[1] !== undefined) {
    return isoMatch[1];
  }
  throw new Error(`Unrecognized Bing date format: "${raw}".`);
}

function parseOptionalBingDate(
  raw: string | null | undefined,
): string | undefined {
  return raw === null || raw === undefined || raw.trim().length === 0
    ? undefined
    : parseBingDate(raw);
}

export function resolveBingSiteUrl(
  input: string,
  sites: readonly BingSite[],
): string {
  return matchVerifiedSiteUrl({
    input,
    available: sites.map((site) => site.url),
    emptyMessage: "Bing site URL cannot be empty.",
    serviceName: "Bing Webmaster Tools",
    bareCandidates: (bare) => [
      `https://${bare}/`,
      `http://${bare}/`,
      `https://${bare}`,
      `http://${bare}`,
    ],
  });
}

function createEnvelopeSchema<T>(inner: z.ZodType<T>): z.ZodType<T> {
  return z.object({ d: inner }).transform((envelope) => envelope.d);
}

export class BingWebmasterClient {
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: BingClientOptions) {
    const key = options.apiKey.trim();
    if (key.length === 0) {
      throw new Error("BingWebmasterClient requires a non-empty apiKey.");
    }
    this.apiKey = key;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  private buildRequestUrl(
    method: string,
    params: Readonly<Record<string, string>> = {},
  ): string {
    const url = new URL(`${BING_API_BASE}/${method}`);
    url.searchParams.set("apikey", this.apiKey);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    return url.toString();
  }

  private async request<T>(
    method: string,
    schema: z.ZodType<T>,
    params: Readonly<Record<string, string>> = {},
  ): Promise<T> {
    const url = this.buildRequestUrl(method, params);
    const safeUrl = sanitizeBingText(url, this.apiKey);

    let response: Response | undefined;
    let networkErrorDetail: string | undefined;
    try {
      response = await this.fetchImpl(url, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      networkErrorDetail = sanitizeBingText(detail, this.apiKey);
    }
    if (response === undefined) {
      throw new Error(
        `Bing Webmaster API request failed (${method} ${safeUrl}): ${networkErrorDetail ?? "unknown error"}`,
      );
    }

    if (!response.ok) {
      const bodyText = await response.text().catch(() => "");
      const safeBody = sanitizeBingText(bodyText, this.apiKey).slice(0, 400);
      throw new Error(
        `Bing Webmaster API error (${method}, HTTP ${String(response.status)}): ${safeBody || response.statusText}`,
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error(
        `Bing Webmaster API returned invalid JSON for ${method} (${safeUrl}).`,
      );
    }

    const parsed = createEnvelopeSchema(schema).safeParse(payload);
    if (!parsed.success) {
      throw new Error(
        `Unexpected Bing Webmaster API response for ${method}: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      );
    }
    return parsed.data;
  }

  async getUserSites(): Promise<BingSite[]> {
    const raw = await this.request("GetUserSites", z.array(RawBingSiteSchema));
    return raw.map((site) => ({
      url: sanitizeBingText(site.Url, this.apiKey),
      isVerified: site.IsVerified,
    }));
  }

  async getQueryStats(siteUrl: string): Promise<BingQueryStat[]> {
    const raw = await this.request(
      "GetQueryStats",
      z.array(RawBingQueryStatSchema),
      { siteUrl },
    );
    return raw.map((row) => ({
      query: row.Query,
      date: parseBingDate(row.Date),
      clicks: row.Clicks,
      impressions: row.Impressions,
      avgClickPosition: row.AvgClickPosition,
      avgImpressionPosition: row.AvgImpressionPosition,
    }));
  }

  async getPageStats(siteUrl: string): Promise<BingPageStat[]> {
    const raw = await this.request(
      "GetPageStats",
      z.array(RawBingPageStatSchema),
      { siteUrl },
    );
    return raw.map((row) => ({
      page: row.Url ?? row.Query ?? "",
      date: parseBingDate(row.Date),
      clicks: row.Clicks,
      impressions: row.Impressions,
      avgClickPosition: row.AvgClickPosition,
      avgImpressionPosition: row.AvgImpressionPosition,
    }));
  }

  async getRankAndTrafficStats(siteUrl: string): Promise<BingTrafficStat[]> {
    const raw = await this.request(
      "GetRankAndTrafficStats",
      z.array(RawBingTrafficStatSchema),
      { siteUrl },
    );
    return raw.map((row) => ({
      date: parseBingDate(row.Date),
      clicks: row.Clicks,
      impressions: row.Impressions,
    }));
  }

  async getCrawlStats(siteUrl: string): Promise<BingCrawlStat[]> {
    const raw = await this.request(
      "GetCrawlStats",
      z.array(RawBingCrawlStatSchema),
      { siteUrl },
    );
    return raw.map((row) => ({
      date: parseBingDate(row.Date),
      crawledPages: row.CrawledPages,
      crawlErrors: row.CrawlErrors,
      inIndex: row.InIndex,
      inLinks: row.InLinks,
      code2xx: row.Code2xx,
      code301: row.Code301,
      code302: row.Code302,
      code4xx: row.Code4xx,
      code5xx: row.Code5xx,
      blockedByRobotsTxt: row.BlockedByRobotsTxt,
    }));
  }

  async getCrawlIssues(siteUrl: string): Promise<BingCrawlIssue[]> {
    const raw = await this.request(
      "GetCrawlIssues",
      z.array(RawBingCrawlIssueSchema),
      { siteUrl },
    );
    return raw.map((row) => ({
      url: row.Url,
      httpCode: row.HttpCode,
      issues: row.Issues,
      inLinks: row.InLinks,
      lastCrawled: parseOptionalBingDate(row.LastCrawled),
      discovered: parseOptionalBingDate(row.Discovered),
    }));
  }

  async getFeeds(siteUrl: string): Promise<BingFeed[]> {
    const raw = await this.request("GetFeeds", z.array(RawBingFeedSchema), {
      siteUrl,
    });
    return raw.map((row) => ({
      url: row.Url,
      type: row.Type ?? undefined,
      status: row.Status ?? undefined,
      submitted: parseOptionalBingDate(row.Submitted),
      lastCrawled: parseOptionalBingDate(row.LastCrawled),
      urlCount: row.UrlCount,
      fileSize: row.FileSize,
      compressed: row.Compressed,
    }));
  }

  async getUrlInfo(siteUrl: string, url: string): Promise<BingUrlInfo> {
    const raw = await this.request("GetUrlInfo", RawBingUrlInfoSchema, {
      siteUrl,
      url,
    });
    return {
      url: raw.Url,
      httpStatus: raw.HttpStatus,
      isPage: raw.IsPage,
      totalChildUrlCount: raw.TotalChildUrlCount,
      anchorCount: raw.AnchorCount,
      discoveryDate: parseOptionalBingDate(raw.DiscoveryDate),
      lastCrawledDate: parseOptionalBingDate(raw.LastCrawledDate),
      documentSize: raw.DocumentSize,
    };
  }
}
