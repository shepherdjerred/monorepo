import { z } from "zod";
import { EventPropertiesSchema, MAX_SQL_ROWS } from "./ingest-contract.ts";
import { PropertyFilterOperatorSchema } from "./property-filter.ts";

export const PropertyFilterSchema = z.object({
  key: z.string().min(1).max(64),
  operator: PropertyFilterOperatorSchema,
  value: z.string().max(256),
});
export type PropertyFilter = z.infer<typeof PropertyFilterSchema>;

export const StageSchema = z.enum(["prod", "beta", "dev"]);
export type Stage = z.infer<typeof StageSchema>;

export const StageFilterSchema = z.enum(["prod", "beta", "dev", "all"]);
export type StageFilter = z.infer<typeof StageFilterSchema>;

export const DateRangeSchema = z.object({
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  days: z.number().int().min(1).max(365).default(30),
  siteKey: z.string().min(1).max(64).optional(),
  stage: StageFilterSchema.default("prod"),
  source: z.string().min(1).max(32).optional(),
});
export type DateRangeInput = z.infer<typeof DateRangeSchema>;

/** Site summary returned publicly (never includes writeToken). */
export const PublicSiteSchema = z.object({
  siteKey: z.string(),
  hostname: z.string(),
  aliases: z.array(z.string()),
  enabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PublicSite = z.infer<typeof PublicSiteSchema>;

export const SitesOutputSchema = z.object({
  sites: z.array(PublicSiteSchema),
});
export type SitesOutput = z.infer<typeof SitesOutputSchema>;

/** Overview procedure. */
export const OverviewInputSchema = z
  .object({
    days: z.number().int().min(1).max(90).default(7),
    stage: StageFilterSchema.default("prod"),
  })
  .default({ days: 7, stage: "prod" });
export type OverviewInput = z.infer<typeof OverviewInputSchema>;

const NonNegativeIntSchema = z.number().int().nonnegative();
const PageviewVisitorsSchema = z.object({
  pageviews: NonNegativeIntSchema,
  uniqueVisitors: NonNegativeIntSchema,
});
const AiReferralCountsSchema = PageviewVisitorsSchema.extend({
  sessions: NonNegativeIntSchema,
});

const OverviewCountersSchema = z.object({
  pageviews24h: NonNegativeIntSchema,
  pageviewsWindow: NonNegativeIntSchema,
  uniqueVisitors24h: NonNegativeIntSchema,
  uniqueVisitorsWindow: NonNegativeIntSchema,
  sessionsWindow: NonNegativeIntSchema,
  rageclicks24h: NonNegativeIntSchema,
  deadClicks24h: NonNegativeIntSchema,
  exceptions24h: NonNegativeIntSchema,
});

export const OverviewSiteRowSchema = OverviewCountersSchema.extend({
  siteKey: z.string(),
  hostname: z.string(),
  dailySeries: z.array(NonNegativeIntSchema),
  p75LcpMs: z.number().nullable(),
  p75InpMs: z.number().nullable(),
  p75Cls: z.number().nullable(),
});
export type OverviewSiteRow = z.infer<typeof OverviewSiteRowSchema>;

export const OverviewOutputSchema = z.object({
  windowDays: z.number().int().positive(),
  generatedAt: z.string(),
  totals: OverviewCountersSchema.extend({
    events24h: NonNegativeIntSchema,
    eventsWindow: NonNegativeIntSchema,
  }),
  dailyBuckets: z.array(z.string()),
  sites: z.array(OverviewSiteRowSchema),
  topPages: z.array(
    PageviewVisitorsSchema.extend({
      siteKey: z.string(),
      host: z.string(),
      pathname: z.string(),
    }),
  ),
  topReferrers: z.array(PageviewVisitorsSchema.extend({ domain: z.string() })),
});
export type OverviewOutput = z.infer<typeof OverviewOutputSchema>;

/** Ops facet input (output uses `@shepherdjerred/ops-model/facets.ts` AnalyticsFacetSchema). */
export const OpsFacetInputSchema = z
  .object({
    siteKeys: z.array(z.string().min(1)).optional(),
  })
  .optional();
export type OpsFacetInput = z.infer<typeof OpsFacetInputSchema>;

/** Trends procedure. */
export const TrendMathSchema = z.enum([
  "total",
  "dau",
  "unique_sessions",
  "unique_guilds",
]);
export type TrendMath = z.infer<typeof TrendMathSchema>;

export const TrendIntervalSchema = z.enum(["hour", "day", "week"]);
export type TrendInterval = z.infer<typeof TrendIntervalSchema>;

export const TrendSeriesQuerySchema = z.object({
  event: z.string().min(1).max(128).nullable(),
  label: z.string().min(1).max(128).optional(),
  math: TrendMathSchema.default("total"),
  filters: z.array(PropertyFilterSchema).max(16).default([]),
});
export type TrendSeriesQuery = z.infer<typeof TrendSeriesQuerySchema>;

export const TrendsInputSchema = DateRangeSchema.extend({
  series: z.array(TrendSeriesQuerySchema).min(1).max(12),
  interval: TrendIntervalSchema.default("day"),
  breakdown: z.string().min(1).max(64).optional(),
  filters: z.array(PropertyFilterSchema).max(16).default([]),
  timezone: z.string().min(1).max(64).default("UTC"),
});
export type TrendsInput = z.infer<typeof TrendsInputSchema>;

export const TrendSeriesResultSchema = z.object({
  label: z.string(),
  event: z.string().nullable(),
  breakdownValue: z.string().nullable(),
  values: z.array(z.number()),
  total: z.number(),
});
export type TrendSeriesResult = z.infer<typeof TrendSeriesResultSchema>;

export const TrendsOutputSchema = z.object({
  interval: TrendIntervalSchema,
  buckets: z.array(z.string()),
  series: z.array(TrendSeriesResultSchema),
});
export type TrendsOutput = z.infer<typeof TrendsOutputSchema>;

/** Funnel procedure. */
export const FunnelStepQuerySchema = z.object({
  event: z.string().min(1).max(128),
  label: z.string().min(1).max(128).optional(),
  filters: z.array(PropertyFilterSchema).max(16).default([]),
});
export type FunnelStepQuery = z.infer<typeof FunnelStepQuerySchema>;

export const FunnelInputSchema = DateRangeSchema.extend({
  steps: z.array(FunnelStepQuerySchema).min(2).max(8),
  windowMinutes: z
    .number()
    .int()
    .min(1)
    .max(60 * 24 * 30)
    .default(60 * 24 * 14),
  filters: z.array(PropertyFilterSchema).max(16).default([]),
  entityKey: z.enum(["person", "distinct_id", "guild"]).default("person"),
});
export type FunnelInput = z.infer<typeof FunnelInputSchema>;

export const FunnelStepResultSchema = z.object({
  index: z.number().int().nonnegative(),
  event: z.string(),
  label: z.string(),
  count: z.number().int().nonnegative(),
  conversionRateFromStart: z.number(),
  conversionRateFromPrevious: z.number(),
  medianSecondsFromPrevious: z.number().nullable(),
});
export type FunnelStepResult = z.infer<typeof FunnelStepResultSchema>;

export const FunnelOutputSchema = z.object({
  windowMinutes: z.number().int().positive(),
  overallConversionRate: z.number(),
  steps: z.array(FunnelStepResultSchema),
});
export type FunnelOutput = z.infer<typeof FunnelOutputSchema>;

/** Retention procedure. */
export const RetentionInputSchema = DateRangeSchema.extend({
  cohortEvent: z.string().min(1).max(128),
  returnEvent: z.string().min(1).max(128).nullable().default(null),
  period: z.enum(["day", "week"]).default("week"),
  periods: z.number().int().min(1).max(12).default(6),
  timezone: z.string().min(1).max(64).default("UTC"),
  firstSeenOnly: z.boolean().default(false),
  excludeIncompleteFollowingPeriod: z.boolean().default(false),
  filters: z.array(PropertyFilterSchema).max(16).default([]),
});
export type RetentionInput = z.infer<typeof RetentionInputSchema>;

export const RetentionCohortRowSchema = z.object({
  cohortStart: z.string(),
  cohortSize: z.number().int().nonnegative(),
  counts: z.array(z.number().int().nonnegative()),
  rates: z.array(z.number()),
});
export type RetentionCohortRow = z.infer<typeof RetentionCohortRowSchema>;

export const RetentionOutputSchema = z.object({
  period: z.enum(["day", "week"]),
  timezone: z.string(),
  periods: z.number().int().positive(),
  cohorts: z.array(RetentionCohortRowSchema),
});
export type RetentionOutput = z.infer<typeof RetentionOutputSchema>;

/** Built-in dashboards. */
export const DashboardIdSchema = z.enum([
  "website-metrics",
  "paid-acquisition",
  "scout-growth",
  "scout-features",
  "storm-product",
  "streambot-usage",
]);
export type DashboardId = z.infer<typeof DashboardIdSchema>;

export const DashboardSummarySchema = z.object({
  id: DashboardIdSchema,
  name: z.string(),
  description: z.string(),
  category: z.enum(["web", "acquisition", "product"]),
  defaultDays: z.number().int().positive(),
  tileCount: z.number().int().positive(),
});
export type DashboardSummary = z.infer<typeof DashboardSummarySchema>;

export const DashboardInputSchema = z.object({
  id: DashboardIdSchema,
  days: z.number().int().min(1).max(365).optional(),
  siteKey: z.string().min(1).max(64).optional(),
  stage: StageFilterSchema.default("prod"),
});
export type DashboardInput = z.infer<typeof DashboardInputSchema>;

export const DashboardTableCellSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);
export type DashboardTableCell = z.infer<typeof DashboardTableCellSchema>;

const DashboardTileBaseSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
});

export const DashboardTileSchema = z.discriminatedUnion("kind", [
  DashboardTileBaseSchema.extend({
    kind: z.literal("trend"),
    display: z.enum(["line", "stacked_bar", "bar"]).default("line"),
    data: TrendsOutputSchema,
  }),
  DashboardTileBaseSchema.extend({
    kind: z.literal("funnel"),
    data: FunnelOutputSchema,
  }),
  DashboardTileBaseSchema.extend({
    kind: z.literal("retention"),
    data: RetentionOutputSchema,
  }),
  DashboardTileBaseSchema.extend({
    kind: z.literal("table"),
    columns: z.array(z.string()),
    rows: z.array(z.record(z.string(), DashboardTableCellSchema)),
  }),
  DashboardTileBaseSchema.extend({
    kind: z.literal("stat"),
    items: z.array(
      z.object({
        label: z.string(),
        value: z.number(),
        unit: z.string().optional(),
      }),
    ),
  }),
]);
export type DashboardTile = z.infer<typeof DashboardTileSchema>;

export const DashboardOutputSchema = z.object({
  id: DashboardIdSchema,
  name: z.string(),
  description: z.string(),
  windowDays: z.number().int().positive(),
  generatedAt: z.string(),
  tiles: z.array(DashboardTileSchema),
});
export type DashboardOutput = z.infer<typeof DashboardOutputSchema>;

/** Friction hotspots. */
export const FrictionInputSchema = z
  .object({
    siteKey: z.string().min(1).max(64).optional(),
    days: z.number().int().min(1).max(90).default(7),
    stage: StageFilterSchema.default("prod"),
    limit: z.number().int().min(1).max(200).default(50),
  })
  .default({ days: 7, stage: "prod", limit: 50 });
export type FrictionInput = z.infer<typeof FrictionInputSchema>;

export const FrictionHotspotSchema = z.object({
  siteKey: z.string(),
  host: z.string(),
  pathname: z.string(),
  selector: z.string(),
  rageclicks: z.number().int().nonnegative(),
  deadClicks: z.number().int().nonnegative(),
  totalFriction: z.number().int().nonnegative(),
  affectedSessions: z.number().int().nonnegative(),
  lastSeenAt: z.string(),
  sampleSessionId: z.string().nullable(),
});
export type FrictionHotspot = z.infer<typeof FrictionHotspotSchema>;

export const FrictionOutputSchema = z.object({
  windowDays: z.number().int().positive(),
  totals: z.object({
    rageclicks: z.number().int().nonnegative(),
    deadClicks: z.number().int().nonnegative(),
    affectedSessions: z.number().int().nonnegative(),
  }),
  hotspots: z.array(FrictionHotspotSchema),
});
export type FrictionOutput = z.infer<typeof FrictionOutputSchema>;

/** Session timeline. */
export const SessionTimelineInputSchema = z.object({
  sessionId: z.string().min(1).max(128),
});
export type SessionTimelineInput = z.infer<typeof SessionTimelineInputSchema>;

export const SessionTimelineEventSchema = z.object({
  id: z.string(),
  occurredAt: z.string(),
  event: z.string(),
  pathname: z.string().nullable(),
  dwellMs: z.number().int().nullable(),
  maxScrollPct: z.number().int().nullable(),
  lcpMs: z.number().nullable(),
  inpMs: z.number().nullable(),
  cls: z.number().nullable(),
  fcpMs: z.number().nullable(),
  properties: EventPropertiesSchema,
});
export type SessionTimelineEvent = z.infer<typeof SessionTimelineEventSchema>;

const ClientAttributionSchema = z.object({
  countryCode: z.string().nullable(),
  browser: z.string().nullable(),
  os: z.string().nullable(),
  deviceType: z.string().nullable(),
  utmSource: z.string().nullable(),
  utmCampaign: z.string().nullable(),
  referrerDomain: z.string().nullable(),
});

export const SessionTimelineOutputSchema = ClientAttributionSchema.extend({
  sessionId: z.string(),
  siteKey: z.string(),
  host: z.string().nullable(),
  distinctId: z.string(),
  personId: z.string(),
  startedAt: z.string(),
  endedAt: z.string(),
  durationMs: z.number().int().nonnegative(),
  city: z.string().nullable(),
  events: z.array(SessionTimelineEventSchema),
});
export type SessionTimelineOutput = z.infer<typeof SessionTimelineOutputSchema>;

/** Live events stream. */
export const LiveEventsInputSchema = z
  .object({
    siteKey: z.string().min(1).max(64).optional(),
    event: z.string().min(1).max(128).optional(),
    guildId: z.string().min(1).max(128).optional(),
    distinctId: z.string().min(1).max(256).optional(),
    sessionId: z.string().min(1).max(128).optional(),
    stage: StageFilterSchema.default("prod"),
    limit: z.number().int().min(1).max(200).default(50),
    before: z.iso.datetime().optional(),
  })
  .default({ stage: "prod", limit: 50 });
export type LiveEventsInput = z.infer<typeof LiveEventsInputSchema>;

export const LiveEventItemSchema = ClientAttributionSchema.extend({
  id: z.string(),
  occurredAt: z.string(),
  receivedAt: z.string(),
  siteKey: z.string(),
  stage: z.string(),
  source: z.string(),
  event: z.string(),
  distinctId: z.string(),
  personId: z.string(),
  guildId: z.string().nullable(),
  sessionId: z.string().nullable(),
  host: z.string().nullable(),
  pathname: z.string().nullable(),
  properties: EventPropertiesSchema,
});
export type LiveEventItem = z.infer<typeof LiveEventItemSchema>;

export const LiveEventsOutputSchema = z.object({
  items: z.array(LiveEventItemSchema),
  nextBefore: z.string().nullable(),
});
export type LiveEventsOutput = z.infer<typeof LiveEventsOutputSchema>;

/** Event schema explorer. */
export const SchemaInputSchema = z
  .object({
    siteKey: z.string().min(1).max(64).optional(),
    days: z.number().int().min(1).max(365).default(30),
    stage: StageFilterSchema.default("prod"),
  })
  .default({ days: 30, stage: "prod" });
export type SchemaInput = z.infer<typeof SchemaInputSchema>;

export const SchemaEventSummarySchema = z.object({
  event: z.string(),
  count: z.number().int().nonnegative(),
  lastSeenAt: z.string(),
  sources: z.array(z.string()),
  siteKeys: z.array(z.string()),
  propertyKeys: z.array(z.string()),
});
export type SchemaEventSummary = z.infer<typeof SchemaEventSummarySchema>;

export const SchemaOutputSchema = z.object({
  windowDays: z.number().int().positive(),
  events: z.array(SchemaEventSummarySchema),
});
export type SchemaOutput = z.infer<typeof SchemaOutputSchema>;

/** Sandboxed SQL runner. */
export const SqlQueryInputSchema = z.object({
  query: z.string().min(1).max(20_000),
  limit: z.number().int().min(1).max(MAX_SQL_ROWS).default(MAX_SQL_ROWS),
});
export type SqlQueryInput = z.infer<typeof SqlQueryInputSchema>;

export const SqlQueryOutputSchema = z.object({
  columns: z.array(z.string()),
  rows: z.array(z.record(z.string(), z.unknown())),
  rowCount: z.number().int().nonnegative(),
  truncated: z.boolean(),
  durationMs: z.number().nonnegative(),
});
export type SqlQueryOutput = z.infer<typeof SqlQueryOutputSchema>;

/** AI referral attribution. */
export const AiReferralsInputSchema = z
  .object({
    days: z.number().int().min(1).max(365).default(30),
    siteKey: z.string().min(1).max(64).optional(),
    stage: StageFilterSchema.default("prod"),
    limit: z.number().int().min(1).max(100).default(20),
  })
  .default({ days: 30, stage: "prod", limit: 20 });
export type AiReferralsInput = z.infer<typeof AiReferralsInputSchema>;

export const AiReferralsOutputSchema = z.object({
  windowDays: z.number().int().positive(),
  generatedAt: z.string(),
  summary: AiReferralCountsSchema.extend({
    totalPageviews: NonNegativeIntSchema,
    sharePercent: z.number().nonnegative(),
  }),
  byProvider: z.array(
    AiReferralCountsSchema.extend({
      provider: z.string(),
      label: z.string(),
      matchedByReferrer: NonNegativeIntSchema,
      matchedByUtm: NonNegativeIntSchema,
    }),
  ),
  bySite: z.array(
    AiReferralCountsSchema.extend({
      siteKey: z.string(),
      topProvider: z.string().nullable(),
    }),
  ),
  topLandingPages: z.array(
    PageviewVisitorsSchema.extend({
      siteKey: z.string(),
      host: z.string(),
      pathname: z.string(),
      provider: z.string(),
    }),
  ),
  daily: z.array(PageviewVisitorsSchema.extend({ day: z.string() })),
});
export type AiReferralsOutput = z.infer<typeof AiReferralsOutputSchema>;
