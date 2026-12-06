import { z } from "zod";
import { buildBotUserAgentOrFilter } from "#lib/edge/bots.ts";
import type { BotCategoryFilter } from "#lib/edge/bots.ts";
import {
  DNS_ANALYTICS_QUERY,
  HTTP_SUMMARY_QUERY,
  R2_ANALYTICS_QUERY,
  RUM_ANALYTICS_QUERY,
  STATUS_BREAKDOWN_QUERY,
  TOP_HOSTS_QUERY,
  TOP_PATHS_QUERY,
  buildBotTrafficQuery,
  buildStatusFilterClause,
  mapBotTraffic,
  mapHttpSummary,
  mapR2Analytics,
  mapRumAnalytics,
  mapSpeedObservatoryPage,
} from "#lib/edge/queries.ts";
import {
  BotTrafficGqlDataSchema,
  CloudflareBotManagementRawSchema,
  CloudflareGraphqlEnvelopeSchema,
  CloudflareRumSiteRawSchema,
  CloudflareSpeedPageRawSchema,
  CloudflareZoneRawSchema,
  DnsAnalyticsGqlDataSchema,
  HttpSummaryGqlDataSchema,
  R2AnalyticsGqlDataSchema,
  RumAnalyticsGqlDataSchema,
  StatusBreakdownGqlDataSchema,
  TopHostsGqlDataSchema,
  TopPathsGqlDataSchema,
  cloudflareRestEnvelopeSchema,
} from "#lib/edge/schemas.ts";
import type {
  BotSettings,
  BotTrafficResult,
  DnsAnalyticsEntry,
  EdgeClientOptions,
  EdgeFetch,
  EdgeZone,
  HttpSummary,
  R2Analytics,
  RumAnalytics,
  RumSite,
  SpeedObservatoryPage,
  StatusBreakdownEntry,
  TopHostEntry,
  TopPathEntry,
} from "#lib/edge/types.ts";

export const DEFAULT_CLOUDFLARE_API_BASE_URL =
  "https://api.cloudflare.com/client/v4";

function sanitizeSecret(text: string, token: string): string {
  return token.length === 0 || !text.includes(token)
    ? text
    : text.split(token).join("[REDACTED]");
}

function isRetentionLimitError(
  message: string,
  code: string | undefined,
): boolean {
  return (
    code === "quota" ||
    /time range|wider than|older than|retention/iu.test(message)
  );
}

export class EdgeClient {
  readonly #token: string;
  readonly #baseUrl: string;
  readonly #fetch: EdgeFetch;

  public constructor(options: EdgeClientOptions) {
    if (options.token.trim().length === 0) {
      throw new Error("CF_API_TOKEN is required to initialize EdgeClient.");
    }
    this.#token = options.token;
    this.#baseUrl = (
      options.baseUrl ?? DEFAULT_CLOUDFLARE_API_BASE_URL
    ).replace(/\/+$/u, "");
    this.#fetch =
      options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  async #requestRest<T>(path: string, resultSchema: z.ZodType<T>): Promise<T> {
    const response = await this.#fetch(`${this.#baseUrl}${path}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${this.#token}`,
        "Content-Type": "application/json",
      },
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(
        sanitizeSecret(
          `Cloudflare REST API error (${String(response.status)}) on ${path}: ${text}`,
          this.#token,
        ),
      );
    }
    const parsed = cloudflareRestEnvelopeSchema(resultSchema).parse(
      JSON.parse(text),
    );
    if (!parsed.success || parsed.result === undefined) {
      const errors = parsed.errors ?? [];
      const detail =
        errors.length > 0
          ? errors.map((e) => e.message).join("; ")
          : "Cloudflare API returned success=false";
      throw new Error(
        sanitizeSecret(
          `Cloudflare REST API error on ${path}: ${detail}`,
          this.#token,
        ),
      );
    }
    return parsed.result;
  }

  public async queryGraphQL<T>(
    query: string,
    variables: Record<string, unknown>,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const response = await this.#fetch(`${this.#baseUrl}/graphql`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.#token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(
        sanitizeSecret(
          `Cloudflare GraphQL HTTP error (${String(response.status)}): ${text}`,
          this.#token,
        ),
      );
    }
    const envelope = CloudflareGraphqlEnvelopeSchema.parse(JSON.parse(text));
    const errors = envelope.errors ?? [];
    if (errors.length > 0) {
      const messages = errors.map((e) => e.message).join("; ");
      const hasRetentionError = errors.some((e) =>
        isRetentionLimitError(e.message, e.extensions?.code),
      );
      const hint = hasRetentionError
        ? " Hint: Cloudflare Free-plan analytics datasets enforce retention and time-range limits; try a shorter --since window (for example, 24h or 7d)."
        : "";
      throw new Error(
        sanitizeSecret(
          `Cloudflare GraphQL error: ${messages}${hint}`,
          this.#token,
        ),
      );
    }
    return schema.parse(envelope.data);
  }

  public async listZones(): Promise<readonly EdgeZone[]> {
    const zones = await this.#requestRest(
      "/zones?per_page=50",
      z.array(CloudflareZoneRawSchema),
    );
    return zones.map((zone) => ({
      id: zone.id,
      name: zone.name,
      status: zone.status,
      planName: zone.plan?.name ?? "Unknown",
      accountId: zone.account?.id ?? "",
    }));
  }

  public async resolveZone(zoneOrId: string): Promise<EdgeZone> {
    const needle = zoneOrId.trim();
    const zones = await this.listZones();
    const lowered = needle.toLowerCase();
    const match = zones.find(
      (zone) => zone.id === needle || zone.name.toLowerCase() === lowered,
    );
    if (match !== undefined) {
      return match;
    }
    const available =
      zones.length > 0
        ? zones.map((zItem) => `${zItem.name} (${zItem.id})`).join(", ")
        : "none";
    throw new Error(
      `Zone "${zoneOrId}" not found. Available zones: ${available}`,
    );
  }

  public async getHttpSummary(
    zoneId: string,
    params: { readonly sinceDate: string; readonly untilDate: string },
  ): Promise<HttpSummary> {
    const data = await this.queryGraphQL(
      HTTP_SUMMARY_QUERY,
      {
        zoneTag: zoneId,
        sinceDate: params.sinceDate,
        untilDate: params.untilDate,
      },
      HttpSummaryGqlDataSchema,
    );
    return mapHttpSummary(data);
  }

  public async getTopHosts(
    zoneId: string,
    params: {
      readonly sinceIso: string;
      readonly untilIso: string;
      readonly limit: number;
    },
  ): Promise<readonly TopHostEntry[]> {
    const data = await this.queryGraphQL(
      TOP_HOSTS_QUERY,
      {
        zoneTag: zoneId,
        limit: params.limit,
        filter: {
          datetime_geq: params.sinceIso,
          datetime_leq: params.untilIso,
        },
      },
      TopHostsGqlDataSchema,
    );
    return (data.viewer.zones[0]?.httpRequestsAdaptiveGroups ?? []).map(
      (group) => ({
        host: group.dimensions.clientRequestHTTPHost,
        requests: group.count,
        visits: group.sum.visits,
        bytes: group.sum.edgeResponseBytes,
      }),
    );
  }

  public async getTopPaths(
    zoneId: string,
    params: {
      readonly sinceIso: string;
      readonly untilIso: string;
      readonly host?: string | undefined;
      readonly statusFilter?: string | undefined;
      readonly limit: number;
    },
  ): Promise<readonly TopPathEntry[]> {
    const filter: Record<string, unknown> = {
      datetime_geq: params.sinceIso,
      datetime_leq: params.untilIso,
      ...buildStatusFilterClause(params.statusFilter),
      ...(params.host !== undefined && params.host.length > 0
        ? { clientRequestHTTPHost: params.host }
        : {}),
    };
    const data = await this.queryGraphQL(
      TOP_PATHS_QUERY,
      { zoneTag: zoneId, limit: params.limit, filter },
      TopPathsGqlDataSchema,
    );
    return (data.viewer.zones[0]?.httpRequestsAdaptiveGroups ?? []).map(
      (group) => ({
        path: group.dimensions.clientRequestPath,
        status: group.dimensions.edgeResponseStatus,
        cacheStatus: group.dimensions.cacheStatus,
        requests: group.count,
        bytes: group.sum.edgeResponseBytes,
      }),
    );
  }

  public async getStatusBreakdown(
    zoneId: string,
    params: {
      readonly sinceIso: string;
      readonly untilIso: string;
      readonly host?: string | undefined;
    },
  ): Promise<readonly StatusBreakdownEntry[]> {
    const filter: Record<string, unknown> = {
      datetime_geq: params.sinceIso,
      datetime_leq: params.untilIso,
      ...(params.host !== undefined && params.host.length > 0
        ? { clientRequestHTTPHost: params.host }
        : {}),
    };
    const data = await this.queryGraphQL(
      STATUS_BREAKDOWN_QUERY,
      { zoneTag: zoneId, filter },
      StatusBreakdownGqlDataSchema,
    );
    const groups = data.viewer.zones[0]?.httpRequestsAdaptiveGroups ?? [];
    const total = groups.reduce((acc, group) => acc + group.count, 0);
    return groups.map((group) => ({
      status: group.dimensions.edgeResponseStatus,
      cacheStatus: group.dimensions.cacheStatus,
      requests: group.count,
      bytes: group.sum.edgeResponseBytes,
      share: total > 0 ? group.count / total : 0,
    }));
  }

  public async getBotTraffic(
    zoneId: string,
    params: {
      readonly sinceIso: string;
      readonly untilIso: string;
      readonly host?: string | undefined;
      readonly category: BotCategoryFilter;
      readonly includePaths: boolean;
      readonly limit: number;
    },
  ): Promise<BotTrafficResult> {
    const filter: Record<string, unknown> = {
      datetime_geq: params.sinceIso,
      datetime_leq: params.untilIso,
      OR: buildBotUserAgentOrFilter(params.category),
      ...(params.host !== undefined && params.host.length > 0
        ? { clientRequestHTTPHost: params.host }
        : {}),
    };
    const data = await this.queryGraphQL(
      buildBotTrafficQuery(params.includePaths),
      { zoneTag: zoneId, limit: params.limit, filter },
      BotTrafficGqlDataSchema,
    );
    return mapBotTraffic(data);
  }

  public async getBotSettings(zoneId: string): Promise<BotSettings> {
    const raw = await this.#requestRest(
      `/zones/${encodeURIComponent(zoneId)}/bot_management`,
      CloudflareBotManagementRawSchema,
    );
    return {
      ai_bots_protection: raw.ai_bots_protection ?? null,
      ai_training: raw.ai_training ?? null,
      crawler_protection: raw.crawler_protection ?? null,
      content_bots_protection: raw.content_bots_protection ?? null,
      fight_mode: raw.fight_mode ?? null,
      enable_js: raw.enable_js ?? null,
    };
  }

  public async listRumSites(accountId: string): Promise<readonly RumSite[]> {
    const sites = await this.#requestRest(
      `/accounts/${encodeURIComponent(accountId)}/rum/site_info/list`,
      z.array(CloudflareRumSiteRawSchema),
    );
    return sites.map((site) => ({
      siteTag: site.site_tag,
      host: site.host ?? site.ruleset?.zone_name ?? null,
      zoneTag: site.zone_tag ?? site.ruleset?.zone_tag ?? null,
      zoneName: site.ruleset?.zone_name ?? null,
      enabled: site.enabled ?? site.ruleset?.enabled ?? false,
      autoInstall: site.auto_install ?? false,
      created: site.created ?? null,
    }));
  }

  public async getRumAnalytics(
    accountId: string,
    params: {
      readonly siteTag?: string | undefined;
      readonly sinceIso: string;
      readonly untilIso: string;
    },
  ): Promise<RumAnalytics> {
    const baseFilter: Record<string, unknown> = {
      datetime_geq: params.sinceIso,
      datetime_leq: params.untilIso,
      ...(params.siteTag !== undefined && params.siteTag.length > 0
        ? { siteTag: params.siteTag }
        : {}),
    };
    const data = await this.queryGraphQL(
      RUM_ANALYTICS_QUERY,
      {
        accountTag: accountId,
        pageloadFilter: baseFilter,
        vitalsFilter: baseFilter,
      },
      RumAnalyticsGqlDataSchema,
    );
    return mapRumAnalytics(data);
  }

  public async getDnsAnalytics(
    zoneId: string,
    params: {
      readonly sinceIso: string;
      readonly untilIso: string;
      readonly rcode?: string | undefined;
      readonly limit: number;
    },
  ): Promise<readonly DnsAnalyticsEntry[]> {
    const filter: Record<string, unknown> = {
      datetime_geq: params.sinceIso,
      datetime_leq: params.untilIso,
      ...(params.rcode !== undefined && params.rcode.length > 0
        ? { responseCode: params.rcode.toUpperCase() }
        : {}),
    };
    const data = await this.queryGraphQL(
      DNS_ANALYTICS_QUERY,
      { zoneTag: zoneId, limit: params.limit, filter },
      DnsAnalyticsGqlDataSchema,
    );
    return (data.viewer.zones[0]?.dnsAnalyticsAdaptiveGroups ?? []).map(
      (group) => ({
        queryName: group.dimensions.queryName,
        queryType: group.dimensions.queryType,
        responseCode: group.dimensions.responseCode,
        count: group.count,
      }),
    );
  }

  public async getR2Analytics(
    accountId: string,
    params: {
      readonly bucketName?: string | undefined;
      readonly sinceIso: string;
      readonly untilIso: string;
    },
  ): Promise<R2Analytics> {
    const baseFilter: Record<string, unknown> = {
      datetime_geq: params.sinceIso,
      datetime_leq: params.untilIso,
      ...(params.bucketName !== undefined && params.bucketName.length > 0
        ? { bucketName: params.bucketName }
        : {}),
    };
    const data = await this.queryGraphQL(
      R2_ANALYTICS_QUERY,
      {
        accountTag: accountId,
        opsFilter: baseFilter,
        storageFilter: baseFilter,
        bwFilter: baseFilter,
      },
      R2AnalyticsGqlDataSchema,
    );
    return mapR2Analytics(data);
  }

  public async getSpeedObservatory(
    zoneId: string,
  ): Promise<readonly SpeedObservatoryPage[]> {
    const pages = await this.#requestRest(
      `/zones/${encodeURIComponent(zoneId)}/speed_api/pages`,
      z.array(CloudflareSpeedPageRawSchema),
    );
    return pages.map((page) => mapSpeedObservatoryPage(page));
  }
}
