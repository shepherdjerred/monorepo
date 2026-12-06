import type { z } from "zod";
import { matchVerifiedSiteUrl } from "#lib/web-insights/site-match.ts";
import {
  exchangeServiceAccountToken,
  redactGscSecrets,
  type GscAccessToken,
  type ServiceAccountKey,
} from "#lib/gsc/auth.ts";
import {
  GscDimensionSchema,
  GscSincePresetSchema,
  GscSitemapSchema,
  ListSitemapsResponseSchema,
  ListSitesResponseSchema,
  SearchAnalyticsResponseSchema,
  UrlInspectionResponseSchema,
  type DateRangeInput,
  type GscClientOptions,
  type GscDimensionFilter,
  type GscFilterOperator,
  type GscSite,
  type GscSitemap,
  type ResolvedDateRange,
  type SearchAnalyticsQueryParams,
  type SearchAnalyticsResponse,
  type UrlInspectionResponse,
} from "#lib/gsc/schemas.ts";

const GSC_WEBMASTERS_BASE =
  "https://searchconsole.googleapis.com/webmasters/v3";
const GSC_INSPECTION_URL =
  "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect";
const TOKEN_REFRESH_MARGIN_MS = 60_000;

const FILTER_OPERATORS: readonly {
  readonly token: string;
  readonly operator: GscFilterOperator;
}[] = [
  { token: "==", operator: "equals" },
  { token: "!=", operator: "notEquals" },
  { token: "=*", operator: "includingRegex" },
  { token: "!*", operator: "excludingRegex" },
  { token: "!~", operator: "notContains" },
  { token: "~", operator: "contains" },
];

export function parseDimensionFilter(expr: string): GscDimensionFilter {
  const trimmed = expr.trim();
  let matchedIndex = -1;
  let matchedToken = "";
  let matchedOperator: GscFilterOperator | undefined;

  for (const entry of FILTER_OPERATORS) {
    const idx = trimmed.indexOf(entry.token);
    if (
      idx > 0 &&
      (matchedIndex === -1 ||
        idx < matchedIndex ||
        (idx === matchedIndex && entry.token.length > matchedToken.length))
    ) {
      matchedIndex = idx;
      matchedToken = entry.token;
      matchedOperator = entry.operator;
    }
  }

  if (matchedIndex === -1 || matchedOperator === undefined) {
    throw new Error(
      `Invalid filter expression "${expr}". Expected <dimension><op><value> using one of ==, !=, ~, !~, =*, !* (e.g. query~astro, page==/blog, country!=usa, query=*^how).`,
    );
  }

  const rawDimension = trimmed.slice(0, matchedIndex).trim();
  const expression = trimmed.slice(matchedIndex + matchedToken.length).trim();
  const dimResult = GscDimensionSchema.safeParse(rawDimension);
  if (!dimResult.success) {
    throw new Error(
      `Invalid filter dimension "${rawDimension}" in "${expr}". Allowed: ${GscDimensionSchema.options.join(", ")}.`,
    );
  }
  if (expression.length === 0) {
    throw new Error(`Filter expression value cannot be empty in "${expr}".`);
  }

  return {
    dimension: dimResult.data,
    operator: matchedOperator,
    expression,
  };
}

function formatUtcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function parseIsoDateStrict(raw: string, flagName: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(raw);
  if (match === null) {
    throw new Error(`Invalid ${flagName}: "${raw}". Expected YYYY-MM-DD.`);
  }
  const [year, month, day] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  ];
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new Error(`Invalid ${flagName}: "${raw}". Date does not exist.`);
  }
  return raw;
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

function subtractTwelveMonths(date: Date): Date {
  const targetYear = date.getUTCFullYear() - 1;
  const targetMonth = date.getUTCMonth();
  const maxDayInMonth = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();
  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      Math.min(date.getUTCDate(), maxDayInMonth),
    ),
  );
}

export function resolveDateRange(
  input: DateRangeInput = {},
): ResolvedDateRange {
  const now = input.now ?? new Date();
  const lagDays = input.state === "all" ? 0 : 2;
  const anchor = shiftUtcDays(now, -lagDays);

  if (
    input.since !== undefined &&
    (input.start !== undefined || input.end !== undefined)
  ) {
    throw new Error("Cannot combine --since with --start or --end.");
  }

  if (input.start !== undefined || input.end !== undefined) {
    if (input.start === undefined) {
      throw new Error("--start is required when --end is specified.");
    }
    const startDate = parseIsoDateStrict(input.start, "--start");
    const endDate =
      input.end === undefined
        ? formatUtcDate(anchor)
        : parseIsoDateStrict(input.end, "--end");
    if (startDate > endDate) {
      throw new Error(
        `Invalid date range: --start (${startDate}) is after --end (${endDate}).`,
      );
    }
    return { startDate, endDate };
  }

  const presetRaw = input.since ?? "28d";
  const preset = GscSincePresetSchema.safeParse(presetRaw);
  if (!preset.success) {
    throw new Error(
      `Invalid --since value "${presetRaw}". Allowed: ${GscSincePresetSchema.options.join(", ")}.`,
    );
  }

  const endDate = formatUtcDate(anchor);
  switch (preset.data) {
    case "7d":
      return { startDate: formatUtcDate(shiftUtcDays(anchor, -6)), endDate };
    case "28d":
      return { startDate: formatUtcDate(shiftUtcDays(anchor, -27)), endDate };
    case "90d":
      return { startDate: formatUtcDate(shiftUtcDays(anchor, -89)), endDate };
    case "12m":
      return {
        startDate: formatUtcDate(subtractTwelveMonths(anchor)),
        endDate,
      };
  }
}

export function resolveSiteUrl(
  input: string,
  sites: readonly GscSite[],
): string {
  return matchVerifiedSiteUrl({
    input,
    available: sites.map((site) => site.siteUrl),
    emptyMessage: "Site URL cannot be empty.",
    serviceName: "Google Search Console",
    skipBarePrefix: "sc-domain:",
    bareCandidates: (bare) => [
      `sc-domain:${bare}`,
      `https://${bare}/`,
      `http://${bare}/`,
    ],
  });
}

export class GscClient {
  private readonly serviceAccountKey: string | ServiceAccountKey | undefined;
  private readonly staticAccessToken: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;
  private cachedToken: GscAccessToken | undefined;

  constructor(options: GscClientOptions) {
    if (
      options.accessToken === undefined &&
      options.serviceAccountKey === undefined
    ) {
      throw new Error(
        "GscClient requires either accessToken or serviceAccountKey.",
      );
    }
    this.serviceAccountKey = options.serviceAccountKey;
    this.staticAccessToken = options.accessToken;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.now = options.now ?? (() => new Date());
  }

  private async getAccessToken(): Promise<string> {
    if (this.staticAccessToken !== undefined) {
      return this.staticAccessToken;
    }
    const currentNow = this.now();
    if (
      this.cachedToken !== undefined &&
      this.cachedToken.expiresAt.getTime() - TOKEN_REFRESH_MARGIN_MS >
        currentNow.getTime()
    ) {
      return this.cachedToken.accessToken;
    }
    if (this.serviceAccountKey === undefined) {
      throw new Error("GscClient has no serviceAccountKey configured.");
    }
    const exchanged = await exchangeServiceAccountToken(
      this.serviceAccountKey,
      { fetchImpl: this.fetchImpl, now: currentNow },
    );
    this.cachedToken = exchanged;
    return exchanged.accessToken;
  }

  private async requestJson<T>(
    url: string,
    schema: z.ZodType<T>,
    init: { readonly method?: "GET" | "POST"; readonly body?: unknown } = {},
  ): Promise<T> {
    const token = await this.getAccessToken();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    };
    let encodedBody: string | undefined;
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
      encodedBody = JSON.stringify(init.body);
    }

    let response: Response | undefined;
    let networkErrorDetail: string | undefined;
    try {
      response = await this.fetchImpl(url, {
        method: init.method ?? "GET",
        headers,
        ...(encodedBody === undefined ? {} : { body: encodedBody }),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      networkErrorDetail = redactGscSecrets(detail, [token]);
    }
    if (response === undefined) {
      throw new Error(
        `GSC API request failed: ${networkErrorDetail ?? "unknown error"}`,
      );
    }

    if (!response.ok) {
      const rawText = await response.text().catch(() => "");
      const safeText = redactGscSecrets(rawText, [token]).slice(0, 500);
      throw new Error(
        `GSC API error (HTTP ${String(response.status)}): ${safeText || response.statusText}`,
      );
    }

    const payload: unknown = await response.json();
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(
        `Unexpected GSC API response shape: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      );
    }
    return parsed.data;
  }

  async listSites(): Promise<GscSite[]> {
    const data = await this.requestJson(
      `${GSC_WEBMASTERS_BASE}/sites`,
      ListSitesResponseSchema,
    );
    return data.siteEntry ?? [];
  }

  async querySearchAnalytics(
    siteUrl: string,
    params: SearchAnalyticsQueryParams,
  ): Promise<SearchAnalyticsResponse> {
    if (
      params.rowLimit !== undefined &&
      (!Number.isInteger(params.rowLimit) ||
        params.rowLimit < 1 ||
        params.rowLimit > 25_000)
    ) {
      throw new Error(
        `Invalid rowLimit: ${String(params.rowLimit)}. Expected an integer between 1 and 25000.`,
      );
    }
    if (
      params.startRow !== undefined &&
      (!Number.isInteger(params.startRow) || params.startRow < 0)
    ) {
      throw new Error(
        `Invalid startRow: ${String(params.startRow)}. Expected a non-negative integer.`,
      );
    }
    const body: Record<string, unknown> = {
      startDate: params.startDate,
      endDate: params.endDate,
      ...(params.dimensions !== undefined && params.dimensions.length > 0
        ? { dimensions: params.dimensions }
        : {}),
      ...(params.type === undefined ? {} : { type: params.type }),
      ...(params.dimensionFilterGroups !== undefined &&
      params.dimensionFilterGroups.length > 0
        ? { dimensionFilterGroups: params.dimensionFilterGroups }
        : {}),
      ...(params.rowLimit === undefined ? {} : { rowLimit: params.rowLimit }),
      ...(params.startRow === undefined ? {} : { startRow: params.startRow }),
      ...(params.dataState === undefined
        ? {}
        : { dataState: params.dataState }),
    };
    const url = `${GSC_WEBMASTERS_BASE}/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
    const data = await this.requestJson(url, SearchAnalyticsResponseSchema, {
      method: "POST",
      body,
    });
    return {
      rows: data.rows ?? [],
      responseAggregationType: data.responseAggregationType,
    };
  }

  async inspectUrl(
    siteUrl: string,
    inspectionUrl: string,
    languageCode?: string,
  ): Promise<UrlInspectionResponse> {
    const body: Record<string, string> = {
      inspectionUrl,
      siteUrl,
      ...(languageCode !== undefined && languageCode.length > 0
        ? { languageCode }
        : {}),
    };
    return this.requestJson(GSC_INSPECTION_URL, UrlInspectionResponseSchema, {
      method: "POST",
      body,
    });
  }

  async listSitemaps(siteUrl: string): Promise<GscSitemap[]> {
    const url = `${GSC_WEBMASTERS_BASE}/sites/${encodeURIComponent(siteUrl)}/sitemaps`;
    const data = await this.requestJson(url, ListSitemapsResponseSchema);
    return data.sitemap ?? [];
  }

  async getSitemap(siteUrl: string, feedpath: string): Promise<GscSitemap> {
    const url = `${GSC_WEBMASTERS_BASE}/sites/${encodeURIComponent(siteUrl)}/sitemaps/${encodeURIComponent(feedpath)}`;
    return this.requestJson(url, GscSitemapSchema);
  }
}
