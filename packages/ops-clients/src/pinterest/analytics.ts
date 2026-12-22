import { z } from "zod";
import {
  chunkIds,
  type PinterestHttpTransport,
  type PinterestQueryMap,
} from "./http.ts";
import {
  PINTEREST_DEFAULT_ANALYTICS_COLUMNS,
  PinterestAnalyticsRowSchema,
  type PinterestAnalyticsLevel,
  type PinterestAnalyticsRow,
  type PinterestGranularity,
  type PinterestTargetingType,
} from "./schemas.ts";

export type PinterestAnalyticsQuery = {
  readonly startDate: string;
  readonly endDate: string;
  readonly granularity?: PinterestGranularity | undefined;
  readonly columns?: readonly string[] | undefined;
};

export type PinterestTargetingAnalyticsQuery = PinterestAnalyticsQuery & {
  readonly targetingTypes: readonly PinterestTargetingType[];
  readonly entityIds?: readonly string[] | undefined;
};

const TargetingMetricsRowSchema = z
  .looseObject({
    targeting_type: z.string().optional(),
    targeting_value: z.string().optional(),
    label: z.string().optional(),
    date: z.string().optional(),
    metrics: PinterestAnalyticsRowSchema.optional(),
  })
  .transform((entry): PinterestAnalyticsRow => {
    const targetingValue = entry.label ?? entry.targeting_value;
    return {
      ...entry.metrics,
      ...(entry.date === undefined ? {} : { DATE: entry.date }),
      ...(entry.targeting_type === undefined
        ? {}
        : { TARGETING_TYPE: entry.targeting_type }),
      ...(targetingValue === undefined
        ? {}
        : { TARGETING_VALUE: targetingValue }),
    };
  });

const TargetingResponseSchema = z.union([
  z
    .object({ data: z.array(TargetingMetricsRowSchema) })
    .transform((res) => res.data),
  z.array(PinterestAnalyticsRowSchema),
]);

export function fetchAdAccountAnalytics(
  http: PinterestHttpTransport,
  adAccountId: string,
  query: PinterestAnalyticsQuery,
): Promise<PinterestAnalyticsRow[]> {
  const columns = query.columns ?? PINTEREST_DEFAULT_ANALYTICS_COLUMNS;
  return http.getJson(
    `/ad_accounts/${encodeURIComponent(adAccountId)}/analytics`,
    z.array(PinterestAnalyticsRowSchema),
    {
      start_date: query.startDate,
      end_date: query.endDate,
      columns: columns.join(","),
      granularity: query.granularity ?? "DAY",
    },
  );
}

export async function fetchEntityAnalytics(input: {
  readonly http: PinterestHttpTransport;
  readonly adAccountId: string;
  readonly level: Exclude<PinterestAnalyticsLevel, "account">;
  readonly entityIds: readonly string[];
  readonly query: PinterestAnalyticsQuery;
}): Promise<PinterestAnalyticsRow[]> {
  if (input.entityIds.length === 0) return [];
  const endpointByLevel = {
    campaign: { segment: "campaigns/analytics", param: "campaign_ids" },
    ad_group: { segment: "ad_groups/analytics", param: "ad_group_ids" },
    ad: { segment: "ads/analytics", param: "ad_ids" },
  } as const;
  const config = endpointByLevel[input.level];
  const columns = input.query.columns ?? PINTEREST_DEFAULT_ANALYTICS_COLUMNS;
  const rows: PinterestAnalyticsRow[] = [];

  for (const chunk of chunkIds(input.entityIds)) {
    const batch = await input.http.getJson(
      `/ad_accounts/${encodeURIComponent(input.adAccountId)}/${config.segment}`,
      z.array(PinterestAnalyticsRowSchema),
      {
        start_date: input.query.startDate,
        end_date: input.query.endDate,
        [config.param]: chunk.join(","),
        columns: columns.join(","),
        granularity: input.query.granularity ?? "DAY",
      },
    );
    rows.push(...batch);
  }
  return rows;
}

export async function fetchTargetingAnalytics(input: {
  readonly http: PinterestHttpTransport;
  readonly adAccountId: string;
  readonly level: PinterestAnalyticsLevel;
  readonly query: PinterestTargetingAnalyticsQuery;
}): Promise<PinterestAnalyticsRow[]> {
  const columns = input.query.columns ?? PINTEREST_DEFAULT_ANALYTICS_COLUMNS;
  const baseQuery: PinterestQueryMap = {
    start_date: input.query.startDate,
    end_date: input.query.endDate,
    targeting_types: input.query.targetingTypes.join(","),
    columns: columns.join(","),
    granularity: input.query.granularity ?? "TOTAL",
  };

  if (input.level === "account") {
    return input.http.getJson(
      `/ad_accounts/${encodeURIComponent(input.adAccountId)}/targeting_analytics`,
      TargetingResponseSchema,
      baseQuery,
    );
  }

  const ids = input.query.entityIds ?? [];
  if (ids.length === 0) return [];
  const endpointByLevel = {
    campaign: {
      segment: "campaigns/targeting_analytics",
      param: "campaign_ids",
    },
    ad_group: {
      segment: "ad_groups/targeting_analytics",
      param: "ad_group_ids",
    },
    ad: { segment: "ads/targeting_analytics", param: "ad_ids" },
  } as const;
  const config = endpointByLevel[input.level];
  const rows: PinterestAnalyticsRow[] = [];
  for (const chunk of chunkIds(ids)) {
    const batch = await input.http.getJson(
      `/ad_accounts/${encodeURIComponent(input.adAccountId)}/${config.segment}`,
      TargetingResponseSchema,
      { ...baseQuery, [config.param]: chunk.join(",") },
    );
    rows.push(...batch);
  }
  return rows;
}
