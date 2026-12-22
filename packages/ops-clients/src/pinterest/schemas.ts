import { z } from "zod";

export const PinterestEntityStatusSchema = z.enum([
  "ACTIVE",
  "PAUSED",
  "ARCHIVED",
  "DRAFT",
  "DELETED_DRAFT",
]);
export type PinterestEntityStatus = z.infer<typeof PinterestEntityStatusSchema>;

export const PinterestGranularitySchema = z.enum([
  "TOTAL",
  "DAY",
  "HOUR",
  "WEEK",
  "MONTH",
]);
export type PinterestGranularity = z.infer<typeof PinterestGranularitySchema>;

export const PinterestAnalyticsLevelSchema = z.enum([
  "account",
  "campaign",
  "ad_group",
  "ad",
]);
export type PinterestAnalyticsLevel = z.infer<
  typeof PinterestAnalyticsLevelSchema
>;

export const PinterestTargetingTypeSchema = z.enum([
  "APPTYPE",
  "GENDER",
  "LOCALE",
  "AGE_BUCKET",
  "LOCATION",
  "GEO",
  "INTEREST",
  "KEYWORD",
  "AUDIENCE_INCLUDE",
  "AUDIENCE_EXCLUDE",
  "PLACEMENT",
]);
export type PinterestTargetingType = z.infer<
  typeof PinterestTargetingTypeSchema
>;

export const PINTEREST_DEFAULT_ANALYTICS_COLUMNS = [
  "SPEND_IN_MICRO_DOLLAR",
  "SPEND_IN_DOLLAR",
  "IMPRESSION_1",
  "IMPRESSION_2",
  "CLICKTHROUGH_1",
  "CLICKTHROUGH_2",
  "OUTBOUND_CLICK_1",
  "OUTBOUND_CLICK_2",
  "REPIN_1",
  "REPIN_2",
  "ENGAGEMENT_1",
  "ENGAGEMENT_2",
  "TOTAL_CONVERSIONS",
  "TOTAL_LEAD",
  "TOTAL_PAGE_VISIT",
  "CTR",
  "ECPC_IN_MICRO_DOLLAR",
  "ECPM_IN_MICRO_DOLLAR",
] as const;

const TrackingUrlsSchema = z
  .record(z.string(), z.union([z.string(), z.array(z.string()), z.null()]))
  .nullable()
  .optional();

export const PinterestAdAccountSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string().nullable().optional(),
  currency: z.string().nullable().optional(),
  country: z.string().nullable().optional(),
  permissions: z.array(z.string()).nullable().optional(),
  owner: z
    .looseObject({
      username: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  created_time: z.number().nullable().optional(),
  updated_time: z.number().nullable().optional(),
});
export type PinterestAdAccount = z.infer<typeof PinterestAdAccountSchema>;

export const PinterestCampaignSchema = z.looseObject({
  id: z.string().min(1),
  ad_account_id: z.string().optional(),
  name: z.string().min(1),
  status: z.string().min(1),
  summary_status: z.string().nullable().optional(),
  objective_type: z.string().nullable().optional(),
  daily_spend_cap: z.number().nullable().optional(),
  lifetime_spend_cap: z.number().nullable().optional(),
  start_time: z.number().nullable().optional(),
  end_time: z.number().nullable().optional(),
  is_campaign_budget_optimization: z.boolean().nullable().optional(),
  is_flexible_daily_budgets: z.boolean().nullable().optional(),
  tracking_urls: TrackingUrlsSchema,
  created_time: z.number().nullable().optional(),
  updated_time: z.number().nullable().optional(),
});
export type PinterestCampaign = z.infer<typeof PinterestCampaignSchema>;

export const PinterestAdGroupSchema = z.looseObject({
  id: z.string().min(1),
  ad_account_id: z.string().optional(),
  campaign_id: z.string().nullable().optional(),
  name: z.string().min(1),
  status: z.string().min(1),
  summary_status: z.string().nullable().optional(),
  billable_event: z.string().nullable().optional(),
  bid_in_micro_currency: z.number().nullable().optional(),
  budget_in_micro_currency: z.number().nullable().optional(),
  budget_type: z.string().nullable().optional(),
  placement_group: z.string().nullable().optional(),
  pacing_delivery_type: z.string().nullable().optional(),
  start_time: z.number().nullable().optional(),
  end_time: z.number().nullable().optional(),
  targeting_spec: z.record(z.string(), z.unknown()).nullable().optional(),
  optimization_goal_metadata: z
    .record(z.string(), z.unknown())
    .nullable()
    .optional(),
  tracking_urls: TrackingUrlsSchema,
  created_time: z.number().nullable().optional(),
  updated_time: z.number().nullable().optional(),
});
export type PinterestAdGroup = z.infer<typeof PinterestAdGroupSchema>;

export const PinterestAdSchema = z.looseObject({
  id: z.string().min(1),
  ad_account_id: z.string().optional(),
  ad_group_id: z.string().nullable().optional(),
  campaign_id: z.string().nullable().optional(),
  pin_id: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  status: z.string().min(1),
  summary_status: z.string().nullable().optional(),
  creative_type: z.string().nullable().optional(),
  destination_url: z.string().nullable().optional(),
  view_tracking_url: z.string().nullable().optional(),
  click_tracking_url: z.string().nullable().optional(),
  review_status: z.string().nullable().optional(),
  rejected_reasons: z.array(z.string()).nullable().optional(),
  rejection_labels: z.array(z.string()).nullable().optional(),
  tracking_urls: TrackingUrlsSchema,
  created_time: z.number().nullable().optional(),
  updated_time: z.number().nullable().optional(),
});
export type PinterestAd = z.infer<typeof PinterestAdSchema>;

export const PinterestPinSchema = z.looseObject({
  id: z.string().min(1),
  board_id: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  alt_text: z.string().nullable().optional(),
  link: z.string().nullable().optional(),
  creative_type: z.string().nullable().optional(),
  created_at: z.string().nullable().optional(),
  media: z.record(z.string(), z.unknown()).nullable().optional(),
});
export type PinterestPin = z.infer<typeof PinterestPinSchema>;

export const PinterestBoardSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().nullable().optional(),
  privacy: z.string().nullable().optional(),
  pin_count: z.number().nullable().optional(),
  follower_count: z.number().nullable().optional(),
});
export type PinterestBoard = z.infer<typeof PinterestBoardSchema>;

export const PinterestAudienceSchema = z.looseObject({
  id: z.string().min(1),
  ad_account_id: z.string().optional(),
  name: z.string().min(1),
  audience_type: z.string().nullable().optional(),
  size: z.number().nullable().optional(),
  status: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  rule: z.record(z.string(), z.unknown()).nullable().optional(),
});
export type PinterestAudience = z.infer<typeof PinterestAudienceSchema>;

export const PinterestConversionTagSchema = z.looseObject({
  id: z.string().min(1),
  ad_account_id: z.string().optional(),
  name: z.string().min(1),
  status: z.string().nullable().optional(),
  enhanced_match_status: z.string().nullable().optional(),
  last_fired_time_ms: z.number().nullable().optional(),
  version: z.string().nullable().optional(),
  configs: z.record(z.string(), z.unknown()).nullable().optional(),
});
export type PinterestConversionTag = z.infer<
  typeof PinterestConversionTagSchema
>;

export const PinterestPageVisitEventSchema = z.looseObject({
  conversion_event: z.string().optional(),
  conversion_tag_id: z.string().optional(),
  created_time: z.number().optional(),
  event_id: z.string().optional(),
  event_data: z.record(z.string(), z.unknown()).nullable().optional(),
});
export type PinterestPageVisitEvent = z.infer<
  typeof PinterestPageVisitEventSchema
>;

export const PinterestKeywordSchema = z.looseObject({
  id: z.string().min(1),
  value: z.string().min(1),
  match_type: z.string().nullable().optional(),
  bid: z.number().nullable().optional(),
  parent_id: z.string().nullable().optional(),
  parent_type: z.string().nullable().optional(),
  archived: z.boolean().nullable().optional(),
});
export type PinterestKeyword = z.infer<typeof PinterestKeywordSchema>;

export const PinterestAnalyticsRowSchema = z.looseObject({
  DATE: z.string().optional(),
  AD_ACCOUNT_ID: z.string().optional(),
  CAMPAIGN_ID: z.string().optional(),
  AD_GROUP_ID: z.string().optional(),
  AD_ID: z.string().optional(),
  TARGETING_TYPE: z.string().optional(),
  TARGETING_VALUE: z.string().optional(),
  IMPRESSION_1: z.number().nullable().optional(),
  IMPRESSION_2: z.number().nullable().optional(),
  CLICKTHROUGH_1: z.number().nullable().optional(),
  CLICKTHROUGH_2: z.number().nullable().optional(),
  OUTBOUND_CLICK_1: z.number().nullable().optional(),
  OUTBOUND_CLICK_2: z.number().nullable().optional(),
  REPIN_1: z.number().nullable().optional(),
  REPIN_2: z.number().nullable().optional(),
  ENGAGEMENT_1: z.number().nullable().optional(),
  ENGAGEMENT_2: z.number().nullable().optional(),
  PIN_CLICK_1: z.number().nullable().optional(),
  PIN_CLICK_2: z.number().nullable().optional(),
  SAVE_1: z.number().nullable().optional(),
  SAVE_2: z.number().nullable().optional(),
  SPEND_IN_MICRO_DOLLAR: z.number().nullable().optional(),
  SPEND_IN_DOLLAR: z.number().nullable().optional(),
  TOTAL_CONVERSIONS: z.number().nullable().optional(),
  TOTAL_LEAD: z.number().nullable().optional(),
  TOTAL_PAGE_VISIT: z.number().nullable().optional(),
  CTR: z.number().nullable().optional(),
  ECPC_IN_MICRO_DOLLAR: z.number().nullable().optional(),
  ECPM_IN_MICRO_DOLLAR: z.number().nullable().optional(),
});
export type PinterestAnalyticsRow = z.infer<typeof PinterestAnalyticsRowSchema>;

export function createPinterestPagedResponseSchema<T extends z.ZodType>(
  itemSchema: T,
) {
  return z.object({
    items: z.array(itemSchema).default([]),
    bookmark: z.string().nullable().optional(),
  });
}

export const PinterestMutationExceptionSchema = z.looseObject({
  code: z.number().optional(),
  message: z.string().optional(),
});

export function createPinterestBatchResponseSchema<T extends z.ZodType>(
  itemSchema: T,
) {
  return z.object({
    items: z
      .array(
        z.object({
          data: itemSchema.nullable().optional(),
          exceptions: z
            .array(PinterestMutationExceptionSchema)
            .nullable()
            .optional(),
        }),
      )
      .default([]),
  });
}

export const PinterestCreatePinInputSchema = z.object({
  board_id: z.string().min(1),
  title: z.string().max(100).optional(),
  description: z.string().max(800).optional(),
  alt_text: z.string().max(500).optional(),
  link: z.url().optional(),
  media_source: z.discriminatedUnion("source_type", [
    z.object({
      source_type: z.literal("image_base64"),
      content_type: z.enum(["image/png", "image/jpeg"]),
      data: z.string().min(1),
    }),
    z.object({
      source_type: z.literal("image_url"),
      url: z.url(),
    }),
  ]),
});
export type PinterestCreatePinInput = z.infer<
  typeof PinterestCreatePinInputSchema
>;

export type PinterestJsonObject = Record<string, unknown>;
