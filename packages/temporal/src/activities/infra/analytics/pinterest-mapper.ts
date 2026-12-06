import { z } from "zod";
import {
  PinterestDailyMetricInputSchema,
  PinterestEntityInputSchema,
  PinterestSyncPayloadSchema,
  type PinterestDailyMetricInput,
  type PinterestEntityInput,
  type PinterestSyncPayload,
} from "@shepherdjerred/analytics/shared/ingest-contract.ts";

export const PinterestOAuthTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.number().optional(),
  scope: z.string().optional(),
});

const TrackingUrlsSchema = z
  .record(z.string(), z.union([z.string(), z.array(z.string()), z.null()]))
  .nullable()
  .optional();

export const PinterestCampaignSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  status: z.string().min(1),
  objective_type: z.string().nullable().optional(),
  ad_account_id: z.string().optional(),
  tracking_urls: TrackingUrlsSchema,
});
export type PinterestCampaign = z.infer<typeof PinterestCampaignSchema>;

export const PinterestAdGroupSchema = z.object({
  id: z.string().min(1),
  campaign_id: z.string().nullable().optional(),
  name: z.string().min(1),
  status: z.string().min(1),
  tracking_urls: TrackingUrlsSchema,
});
export type PinterestAdGroup = z.infer<typeof PinterestAdGroupSchema>;

export const PinterestAdSchema = z.object({
  id: z.string().min(1),
  ad_group_id: z.string().nullable().optional(),
  campaign_id: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  status: z.string().min(1),
  destination_url: z.string().nullable().optional(),
  tracking_urls: TrackingUrlsSchema,
});
export type PinterestAd = z.infer<typeof PinterestAdSchema>;

export function createPinterestPagedResponseSchema<T extends z.ZodType>(
  itemSchema: T,
) {
  return z.object({
    items: z.array(itemSchema).default([]),
    bookmark: z.string().nullable().optional(),
  });
}

const NullableNumberSchema = z.number().nullable().optional();

export const PinterestAnalyticsRowSchema = z.object({
  DATE: z.string().min(1),
  CAMPAIGN_ID: z.string().optional(),
  AD_GROUP_ID: z.string().optional(),
  AD_ID: z.string().optional(),
  IMPRESSION_1: NullableNumberSchema,
  IMPRESSION_2: NullableNumberSchema,
  CLICKTHROUGH_1: NullableNumberSchema,
  CLICKTHROUGH_2: NullableNumberSchema,
  OUTBOUND_CLICK_1: NullableNumberSchema,
  OUTBOUND_CLICK_2: NullableNumberSchema,
  SPEND_IN_MICRO_DOLLAR: NullableNumberSchema,
  SPEND_IN_DOLLAR: NullableNumberSchema,
  TOTAL_CONVERSIONS: NullableNumberSchema,
  CTR: NullableNumberSchema,
  ECPC_IN_MICRO_DOLLAR: NullableNumberSchema,
});
export type PinterestAnalyticsRow = z.infer<typeof PinterestAnalyticsRowSchema>;

export type PinterestEntityType = "campaign" | "ad_group" | "ad";

type ExtractedUtm = {
  readonly utmCampaign: string | null;
  readonly utmContent: string | null;
};

function collectTrackingUrlStrings(
  trackingUrls: z.infer<typeof TrackingUrlsSchema>,
): string[] {
  if (trackingUrls === null || trackingUrls === undefined) return [];
  const collected: string[] = [];
  for (const value of Object.values(trackingUrls)) {
    if (typeof value === "string") {
      collected.push(value);
    } else if (Array.isArray(value)) {
      collected.push(...value);
    }
  }
  return collected;
}

function readBoundedParam(params: URLSearchParams, key: string): string | null {
  const value = params.get(key)?.trim();
  return value === undefined || value.length === 0 ? null : value.slice(0, 128);
}

export function extractUtmFromUrls(
  urls: readonly (string | null | undefined)[],
): ExtractedUtm {
  let utmCampaign: string | null = null;
  let utmContent: string | null = null;
  for (const candidate of urls) {
    if (candidate === null || candidate === undefined || candidate === "") {
      continue;
    }
    try {
      const parsed = new URL(candidate);
      utmCampaign ??= readBoundedParam(parsed.searchParams, "utm_campaign");
      utmContent ??= readBoundedParam(parsed.searchParams, "utm_content");
    } catch {
      continue;
    }
    if (utmCampaign !== null && utmContent !== null) break;
  }
  return { utmCampaign, utmContent };
}

function toNonNegativeInt(value: number | null | undefined): number {
  return value === null || value === undefined || !Number.isFinite(value)
    ? 0
    : Math.max(0, Math.round(value));
}

export function toSpendMicros(row: {
  readonly SPEND_IN_MICRO_DOLLAR?: number | null | undefined;
  readonly SPEND_IN_DOLLAR?: number | null | undefined;
}): number {
  const micros = row.SPEND_IN_MICRO_DOLLAR;
  if (micros !== null && micros !== undefined && Number.isFinite(micros)) {
    return Math.max(0, Math.round(micros));
  }
  const dollars = row.SPEND_IN_DOLLAR;
  return dollars !== null && dollars !== undefined && Number.isFinite(dollars)
    ? Math.max(0, Math.round(dollars * 1_000_000))
    : 0;
}

function resolveEntityIdForMetric(
  entityType: PinterestEntityType,
  row: PinterestAnalyticsRow,
): string | undefined {
  if (entityType === "campaign") return row.CAMPAIGN_ID;
  if (entityType === "ad_group") return row.AD_GROUP_ID;
  return row.AD_ID;
}

function resolveCtr(
  rawCtr: number | null | undefined,
  impressions: number,
  clicks: number,
): number | null {
  if (
    rawCtr !== null &&
    rawCtr !== undefined &&
    Number.isFinite(rawCtr) &&
    rawCtr >= 0
  ) {
    return rawCtr;
  }
  return impressions > 0 ? clicks / impressions : null;
}

function resolveCpcMicros(
  rawEcpcMicros: number | null | undefined,
  spendMicros: number,
  clicks: number,
): number | null {
  if (
    rawEcpcMicros !== null &&
    rawEcpcMicros !== undefined &&
    Number.isFinite(rawEcpcMicros) &&
    rawEcpcMicros >= 0
  ) {
    return Math.round(rawEcpcMicros);
  }
  return clicks > 0 ? Math.round(spendMicros / clicks) : null;
}

export function mapPinterestEntities(input: {
  readonly campaigns: readonly PinterestCampaign[];
  readonly adGroups: readonly PinterestAdGroup[];
  readonly ads: readonly PinterestAd[];
}): PinterestEntityInput[] {
  const campaignUtmById = new Map<string, string>();
  const adGroupUtmById = new Map<string, string>();

  const adEntities = input.ads.map((ad) => {
    const utm = extractUtmFromUrls([
      ad.destination_url,
      ...collectTrackingUrlStrings(ad.tracking_urls),
    ]);
    if (utm.utmCampaign !== null) {
      if (
        ad.ad_group_id !== null &&
        ad.ad_group_id !== undefined &&
        !adGroupUtmById.has(ad.ad_group_id)
      ) {
        adGroupUtmById.set(ad.ad_group_id, utm.utmCampaign);
      }
      if (
        ad.campaign_id !== null &&
        ad.campaign_id !== undefined &&
        !campaignUtmById.has(ad.campaign_id)
      ) {
        campaignUtmById.set(ad.campaign_id, utm.utmCampaign);
      }
    }
    const trimmedName = ad.name?.trim();
    const resolvedName =
      trimmedName !== undefined && trimmedName.length > 0
        ? trimmedName.slice(0, 256)
        : `Ad ${ad.id}`;
    return PinterestEntityInputSchema.parse({
      entityType: "ad",
      entityId: ad.id,
      parentId: ad.ad_group_id ?? ad.campaign_id ?? null,
      name: resolvedName,
      status: ad.status,
      utmCampaign: utm.utmCampaign,
      utmContent: utm.utmContent,
      metadata: {
        ...(ad.campaign_id == null ? {} : { campaignId: ad.campaign_id }),
        ...(ad.destination_url == null
          ? {}
          : { destinationUrl: ad.destination_url }),
      },
    });
  });

  const adGroupEntities = input.adGroups.map((group) => {
    const utm = extractUtmFromUrls(
      collectTrackingUrlStrings(group.tracking_urls),
    );
    const resolvedUtmCampaign =
      utm.utmCampaign ?? adGroupUtmById.get(group.id) ?? null;
    if (
      resolvedUtmCampaign !== null &&
      group.campaign_id !== null &&
      group.campaign_id !== undefined &&
      !campaignUtmById.has(group.campaign_id)
    ) {
      campaignUtmById.set(group.campaign_id, resolvedUtmCampaign);
    }
    return PinterestEntityInputSchema.parse({
      entityType: "ad_group",
      entityId: group.id,
      parentId: group.campaign_id ?? null,
      name: group.name.slice(0, 256),
      status: group.status,
      utmCampaign: resolvedUtmCampaign,
      utmContent: utm.utmContent,
    });
  });

  const campaignEntities = input.campaigns.map((campaign) => {
    const utm = extractUtmFromUrls(
      collectTrackingUrlStrings(campaign.tracking_urls),
    );
    return PinterestEntityInputSchema.parse({
      entityType: "campaign",
      entityId: campaign.id,
      parentId: null,
      name: campaign.name.slice(0, 256),
      status: campaign.status,
      objectiveType: campaign.objective_type ?? null,
      utmCampaign: utm.utmCampaign ?? campaignUtmById.get(campaign.id) ?? null,
      utmContent: utm.utmContent,
    });
  });

  return [...campaignEntities, ...adGroupEntities, ...adEntities];
}

export function mapPinterestDailyMetrics(
  entityType: PinterestEntityType,
  rows: readonly PinterestAnalyticsRow[],
): PinterestDailyMetricInput[] {
  const mapped: PinterestDailyMetricInput[] = [];
  for (const row of rows) {
    const day = row.DATE.slice(0, 10);
    const entityId = resolveEntityIdForMetric(entityType, row);
    if (
      entityId === undefined ||
      entityId.length === 0 ||
      !/^\d{4}-\d{2}-\d{2}$/u.test(day)
    ) {
      continue;
    }
    const impressions =
      toNonNegativeInt(row.IMPRESSION_1) + toNonNegativeInt(row.IMPRESSION_2);
    const clicks =
      toNonNegativeInt(row.CLICKTHROUGH_1) +
      toNonNegativeInt(row.CLICKTHROUGH_2);
    const outboundClicks =
      toNonNegativeInt(row.OUTBOUND_CLICK_1) +
      toNonNegativeInt(row.OUTBOUND_CLICK_2);
    const spendMicros = toSpendMicros(row);
    const conversions = toNonNegativeInt(row.TOTAL_CONVERSIONS);
    mapped.push(
      PinterestDailyMetricInputSchema.parse({
        day,
        entityType,
        entityId,
        impressions,
        clicks,
        outboundClicks,
        spendMicros,
        conversions,
        ctr: resolveCtr(row.CTR, impressions, clicks),
        cpcMicros: resolveCpcMicros(
          row.ECPC_IN_MICRO_DOLLAR,
          spendMicros,
          clicks,
        ),
      }),
    );
  }
  return mapped;
}

export function buildPinterestSyncPayload(input: {
  readonly campaigns: readonly PinterestCampaign[];
  readonly adGroups: readonly PinterestAdGroup[];
  readonly ads: readonly PinterestAd[];
  readonly campaignMetrics: readonly PinterestAnalyticsRow[];
  readonly adGroupMetrics: readonly PinterestAnalyticsRow[];
  readonly adMetrics: readonly PinterestAnalyticsRow[];
}): PinterestSyncPayload {
  return PinterestSyncPayloadSchema.parse({
    entities: mapPinterestEntities({
      campaigns: input.campaigns,
      adGroups: input.adGroups,
      ads: input.ads,
    }),
    dailyMetrics: [
      ...mapPinterestDailyMetrics("campaign", input.campaignMetrics),
      ...mapPinterestDailyMetrics("ad_group", input.adGroupMetrics),
      ...mapPinterestDailyMetrics("ad", input.adMetrics),
    ],
  });
}

export function buildRollingDateRange(
  now: Date,
  windowDays: number,
): { readonly startDate: string; readonly endDate: string } {
  const safeDays = Math.max(1, Math.floor(windowDays));
  const endUtc = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const startUtc = new Date(endUtc.getTime() - (safeDays - 1) * 86_400_000);
  return {
    startDate: startUtc.toISOString().slice(0, 10),
    endDate: endUtc.toISOString().slice(0, 10),
  };
}

export function chunkIds(
  ids: readonly string[],
  chunkSize = 100,
): readonly (readonly string[])[] {
  const size = Math.max(1, Math.floor(chunkSize));
  const chunks: (readonly string[])[] = [];
  for (let index = 0; index < ids.length; index += size) {
    chunks.push(ids.slice(index, index + size));
  }
  return chunks;
}
