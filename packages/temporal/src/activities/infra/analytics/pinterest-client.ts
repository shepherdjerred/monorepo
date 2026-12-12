import { ApplicationFailure } from "@temporalio/common";
import { z } from "zod";
import { redactSecrets, type AnalyticsFetch } from "./analytics-http.ts";
import {
  PinterestAdGroupSchema,
  PinterestAdSchema,
  PinterestAnalyticsRowSchema,
  PinterestCampaignSchema,
  PinterestOAuthTokenResponseSchema,
  chunkIds,
  createPinterestPagedResponseSchema,
  type PinterestAd,
  type PinterestAdGroup,
  type PinterestAnalyticsRow,
  type PinterestCampaign,
  type PinterestEntityType,
} from "./pinterest-mapper.ts";

export const PINTEREST_API_BASE = "https://api.pinterest.com/v5";
export const DEFAULT_PINTEREST_AD_ACCOUNT_ID = "549768245877";
export const PINTEREST_ANALYTICS_WINDOW_DAYS = 30;

const PINTEREST_HTTP_TIMEOUT_MS = 30_000;
const PINTEREST_PAGE_SIZE = 250;
const PINTEREST_MAX_PAGES = 50;
const PINTEREST_ANALYTICS_ID_CHUNK_SIZE = 100;
const PINTEREST_ENTITY_STATUSES = ["ACTIVE", "PAUSED", "ARCHIVED"] as const;

export const PINTEREST_ANALYTICS_COLUMNS = [
  "SPEND_IN_MICRO_DOLLAR",
  "SPEND_IN_DOLLAR",
  "IMPRESSION_1",
  "IMPRESSION_2",
  "CLICKTHROUGH_1",
  "CLICKTHROUGH_2",
  "OUTBOUND_CLICK_1",
  "OUTBOUND_CLICK_2",
  "TOTAL_CONVERSIONS",
  "CTR",
  "ECPC_IN_MICRO_DOLLAR",
] as const;

export type PinterestOAuthCredentials = {
  readonly clientId: string;
  readonly clientSecret: string;
};

function parseJsonOrThrow(rawText: string, context: string): unknown {
  try {
    return JSON.parse(rawText);
  } catch {
    throw new Error(`${context} returned invalid JSON`);
  }
}

export async function exchangePinterestClientCredentials(input: {
  readonly credentials: PinterestOAuthCredentials;
  readonly fetchImpl: AnalyticsFetch;
}): Promise<string> {
  const { clientId, clientSecret } = input.credentials;
  const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString(
    "base64",
  );
  const form = new URLSearchParams({
    grant_type: "client_credentials",
    scope: "ads:read",
  });

  const response = await input.fetchImpl(`${PINTEREST_API_BASE}/oauth/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basicAuth}`,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: form.toString(),
    signal: AbortSignal.timeout(PINTEREST_HTTP_TIMEOUT_MS),
  });
  const rawText = await response.text();
  if (!response.ok) {
    const message = `Pinterest OAuth client credentials failed with HTTP ${String(response.status)}`;
    if (
      response.status === 400 ||
      response.status === 401 ||
      response.status === 403
    ) {
      throw ApplicationFailure.nonRetryable(message, "PinterestAuthError");
    }
    throw new Error(message);
  }
  const parsed = PinterestOAuthTokenResponseSchema.parse(
    parseJsonOrThrow(rawText, "Pinterest OAuth client credentials"),
  );
  return parsed.access_token;
}

async function pinterestGetJson<T extends z.ZodType>(input: {
  readonly accessToken: string;
  readonly url: string;
  readonly schema: T;
  readonly fetchImpl: AnalyticsFetch;
  readonly secrets: readonly string[];
}): Promise<z.infer<T>> {
  const response = await input.fetchImpl(input.url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(PINTEREST_HTTP_TIMEOUT_MS),
  });
  const rawText = redactSecrets(await response.text(), input.secrets);
  if (!response.ok) {
    const message = `Pinterest API GET ${input.url} failed with HTTP ${String(response.status)}: ${rawText.slice(0, 500)}`;
    if (response.status === 401 || response.status === 403) {
      throw ApplicationFailure.nonRetryable(message, "PinterestAuthError");
    }
    throw new Error(message);
  }
  return input.schema.parse(
    parseJsonOrThrow(rawText, `Pinterest API GET ${input.url}`),
  );
}

async function fetchPagedEntities<T extends z.ZodType>(input: {
  readonly accessToken: string;
  readonly basePath: string;
  readonly itemSchema: T;
  readonly fetchImpl: AnalyticsFetch;
  readonly secrets: readonly string[];
  readonly queryParams?: Readonly<Record<string, readonly string[]>>;
}): Promise<z.infer<T>[]> {
  const ResponseSchema = createPinterestPagedResponseSchema(input.itemSchema);
  const items: z.infer<T>[] = [];
  let bookmark: string | undefined;

  for (let page = 0; page < PINTEREST_MAX_PAGES; page += 1) {
    const query = new URLSearchParams({
      page_size: String(PINTEREST_PAGE_SIZE),
    });
    for (const status of PINTEREST_ENTITY_STATUSES) {
      query.append("entity_statuses", status);
    }
    for (const [name, values] of Object.entries(input.queryParams ?? {})) {
      for (const value of values) query.append(name, value);
    }
    if (bookmark !== undefined) {
      query.set("bookmark", bookmark);
    }
    const url = `${PINTEREST_API_BASE}${input.basePath}?${query.toString()}`;
    const result = await pinterestGetJson({
      accessToken: input.accessToken,
      url,
      schema: ResponseSchema,
      fetchImpl: input.fetchImpl,
      secrets: input.secrets,
    });
    items.push(...result.items);
    if (
      result.bookmark === null ||
      result.bookmark === undefined ||
      result.bookmark.length === 0
    ) {
      return items;
    }
    bookmark = result.bookmark;
  }

  throw new Error("Pinterest pagination exceeded the page limit");
}

const ANALYTICS_ENDPOINT_CONFIG: Record<
  PinterestEntityType,
  { readonly segment: string; readonly idsParam: string }
> = {
  campaign: { segment: "campaigns/analytics", idsParam: "campaign_ids" },
  ad_group: { segment: "ad_groups/analytics", idsParam: "ad_group_ids" },
  ad: { segment: "ads/analytics", idsParam: "ad_ids" },
};

async function fetchEntityAnalytics(input: {
  readonly accessToken: string;
  readonly adAccountId: string;
  readonly entityType: PinterestEntityType;
  readonly entityIds: readonly string[];
  readonly startDate: string;
  readonly endDate: string;
  readonly fetchImpl: AnalyticsFetch;
  readonly secrets: readonly string[];
}): Promise<PinterestAnalyticsRow[]> {
  if (input.entityIds.length === 0) return [];
  const config = ANALYTICS_ENDPOINT_CONFIG[input.entityType];
  const rows: PinterestAnalyticsRow[] = [];

  for (const idChunk of chunkIds(
    input.entityIds,
    PINTEREST_ANALYTICS_ID_CHUNK_SIZE,
  )) {
    const query = new URLSearchParams({
      start_date: input.startDate,
      end_date: input.endDate,
      columns: PINTEREST_ANALYTICS_COLUMNS.join(","),
      granularity: "DAY",
    });
    for (const id of idChunk) query.append(config.idsParam, id);
    const url = `${PINTEREST_API_BASE}/ad_accounts/${encodeURIComponent(input.adAccountId)}/${config.segment}?${query.toString()}`;
    const batch = await pinterestGetJson({
      accessToken: input.accessToken,
      url,
      schema: z.array(PinterestAnalyticsRowSchema),
      fetchImpl: input.fetchImpl,
      secrets: input.secrets,
    });
    rows.push(...batch);
  }
  return rows;
}

export type PinterestWarehouseSnapshot = {
  readonly campaigns: readonly PinterestCampaign[];
  readonly adGroups: readonly PinterestAdGroup[];
  readonly ads: readonly PinterestAd[];
  readonly campaignMetrics: readonly PinterestAnalyticsRow[];
  readonly adGroupMetrics: readonly PinterestAnalyticsRow[];
  readonly adMetrics: readonly PinterestAnalyticsRow[];
};

export async function fetchPinterestWarehouseSnapshot(input: {
  readonly accessToken: string;
  readonly adAccountId: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly fetchImpl: AnalyticsFetch;
  readonly secrets: readonly string[];
}): Promise<PinterestWarehouseSnapshot> {
  const accountPrefix = `/ad_accounts/${encodeURIComponent(input.adAccountId)}`;
  const [campaigns, ads] = await Promise.all([
    fetchPagedEntities({
      accessToken: input.accessToken,
      basePath: `${accountPrefix}/campaigns`,
      itemSchema: PinterestCampaignSchema,
      fetchImpl: input.fetchImpl,
      secrets: input.secrets,
    }),
    fetchPagedEntities({
      accessToken: input.accessToken,
      basePath: `${accountPrefix}/ads`,
      itemSchema: PinterestAdSchema,
      fetchImpl: input.fetchImpl,
      secrets: input.secrets,
    }),
  ]);
  const adGroups: PinterestAdGroup[] = [];
  for (const campaignIds of chunkIds(
    campaigns.map((campaign) => campaign.id),
    100,
  )) {
    adGroups.push(
      ...(await fetchPagedEntities({
        accessToken: input.accessToken,
        basePath: `${accountPrefix}/ad_groups`,
        itemSchema: PinterestAdGroupSchema,
        fetchImpl: input.fetchImpl,
        secrets: input.secrets,
        queryParams: { campaign_ids: campaignIds },
      })),
    );
  }

  const [campaignMetrics, adGroupMetrics, adMetrics] = await Promise.all([
    fetchEntityAnalytics({
      accessToken: input.accessToken,
      adAccountId: input.adAccountId,
      entityType: "campaign",
      entityIds: campaigns.map((campaign) => campaign.id),
      startDate: input.startDate,
      endDate: input.endDate,
      fetchImpl: input.fetchImpl,
      secrets: input.secrets,
    }),
    fetchEntityAnalytics({
      accessToken: input.accessToken,
      adAccountId: input.adAccountId,
      entityType: "ad_group",
      entityIds: adGroups.map((group) => group.id),
      startDate: input.startDate,
      endDate: input.endDate,
      fetchImpl: input.fetchImpl,
      secrets: input.secrets,
    }),
    fetchEntityAnalytics({
      accessToken: input.accessToken,
      adAccountId: input.adAccountId,
      entityType: "ad",
      entityIds: ads.map((ad) => ad.id),
      startDate: input.startDate,
      endDate: input.endDate,
      fetchImpl: input.fetchImpl,
      secrets: input.secrets,
    }),
  ]);

  return {
    campaigns,
    adGroups,
    ads,
    campaignMetrics,
    adGroupMetrics,
    adMetrics,
  };
}
