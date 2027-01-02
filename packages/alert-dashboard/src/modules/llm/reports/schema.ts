/**
 * Wire shapes of the LLM Gateway's reporting endpoints under `/admin/v1`.
 *
 * API cost and subscription equivalent are different kinds of money: the first
 * is charged, the second is what plan usage would have cost. Nothing here adds
 * them together, and a null stays null so a page can say "unknown".
 */
import { z } from "zod";

import {
  BillingModeSchema,
  IsoDateTimeSchema,
  RecordedProviderSchema,
} from "#modules/llm/schema.ts";

const CountSchema = z.number().int().nonnegative();
const NullableTextSchema = z.string().nullable();

const TotalsShape = {
  request_count: CountSchema,
  error_count: CountSchema,
  unpriced_request_count: CountSchema,
  fallback_count: CountSchema,
  input_tokens: CountSchema,
  cached_input_tokens: CountSchema,
  cache_read_tokens: CountSchema,
  cache_write_tokens: CountSchema,
  output_tokens: CountSchema,
  reasoning_tokens: CountSchema,
  cache_hit_rate: z.number().nullable(),
  api_cost_usd: z.number(),
  subscription_equivalent_usd: z.number(),
  complimentary_discount_usd: z.number(),
};
const TotalsSchema = z.object(TotalsShape);
export type Totals = z.infer<typeof TotalsSchema>;

const LatencyShape = {
  duration_ms_p50: z.number().nullable(),
  duration_ms_p95: z.number().nullable(),
  ttft_ms_p50: z.number().nullable(),
  ttft_ms_p95: z.number().nullable(),
};

export const SessionRowSchema = z.object({
  session_key: z.string().min(1),
  session_id: NullableTextSchema,
  launch_id: NullableTextSchema,
  agent_key: NullableTextSchema,
  hc_terminal: NullableTextSchema,
  host: NullableTextSchema,
  caller: NullableTextSchema,
  models: z.array(z.string()),
  providers: z.array(z.string()),
  first_turn_at: IsoDateTimeSchema,
  last_turn_at: IsoDateTimeSchema,
  ...TotalsShape,
});
export type SessionRow = z.infer<typeof SessionRowSchema>;

export const SessionTurnSchema = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  trace_id: NullableTextSchema,
  /** Null for a turn recorded before the gateway kept it. */
  span_id: NullableTextSchema.default(null),
  /** With a span, null means that the archive index has no entry, so far. */
  archive_key: NullableTextSchema.default(null),
  session_id: NullableTextSchema,
  launch_id: NullableTextSchema,
  agent_key: NullableTextSchema,
  hc_terminal: NullableTextSchema,
  caller: z.string(),
  host: NullableTextSchema,
  billing_mode: BillingModeSchema,
  provider: z.string(),
  model: z.string(),
  response_model: NullableTextSchema,
  service_tier: NullableTextSchema,
  status_code: z.number().int(),
  duration_ms: z.number().nullable(),
  ttft_ms: z.number().nullable(),
  fallback_count: CountSchema,
  input_tokens: CountSchema,
  cached_input_tokens: CountSchema,
  cache_read_tokens: CountSchema,
  cache_write_tokens: CountSchema,
  output_tokens: CountSchema,
  reasoning_tokens: CountSchema,
  cost_usd: z.number(),
  cost_basis: NullableTextSchema,
  cost_basis_model: NullableTextSchema,
  gross_catalog_cost_usd: z.number().nullable(),
  complimentary_discount_usd: z.number(),
  created_at: IsoDateTimeSchema,
});
export type SessionTurn = z.infer<typeof SessionTurnSchema>;

export const SpendGroupBySchema = z.enum([
  "caller",
  "model",
  "provider",
  "virtual_key",
  "host",
  "billing_mode",
]);
export type SpendGroupBy = z.infer<typeof SpendGroupBySchema>;
/** `total` is one row for everything, with percentiles that groups lack. */
export const SpendReportGroupSchema = z.enum([
  ...SpendGroupBySchema.options,
  "total",
]);

export const GroupedSpendRowSchema = z.object({
  group_value: NullableTextSchema,
  billing_mode: BillingModeSchema,
  ...TotalsShape,
  ...LatencyShape,
  cache_savings_usd: z.number(),
});
export type GroupedSpendRow = z.infer<typeof GroupedSpendRowSchema>;

/** Covers both billing modes, so money and estimates stay in two fields. */
export const TotalSpendRowSchema = z.object({
  group_value: z.null(),
  billing_mode: z.null(),
  ...TotalsShape,
  ...LatencyShape,
  api_cache_savings_usd: z.number(),
  subscription_cache_savings_usd: z.number(),
});
export type TotalSpendRow = z.infer<typeof TotalSpendRowSchema>;

export const GroupedDailySpendRowSchema = GroupedSpendRowSchema.extend({
  day: z.iso.date(),
});
export type GroupedDailySpendRow = z.infer<typeof GroupedDailySpendRowSchema>;

const FacetValuesSchema = z.array(
  z.object({ value: NullableTextSchema, count: CountSchema }),
);
export const FacetsSchema = z.object({
  provider: FacetValuesSchema,
  host: FacetValuesSchema,
  billing_mode: FacetValuesSchema,
  caller: FacetValuesSchema,
  model: FacetValuesSchema,
  status_class: FacetValuesSchema,
  cost_basis: FacetValuesSchema,
});
export type Facets = z.infer<typeof FacetsSchema>;

/**
 * Price fields differ by modality and belong to the gateway's catalog, so Hub
 * keeps the record open and lists every field it carries.
 */
const PricingSchema = z.record(z.string(), z.unknown());

/** The gateway writes a catalog field that an entry lacks as null. */
function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => withoutNulls(item));
  const record = PricingSchema.safeParse(value);
  if (!record.success) return value;
  return Object.fromEntries(
    Object.entries(record.data)
      .filter(([, field]) => field !== null)
      .map(([name, field]) => [name, withoutNulls(field)]),
  );
}

export const CatalogModelSchema = z.preprocess(
  withoutNulls,
  z.object({
    id: z.string().min(1),
    provider: z.string(),
    displayName: z.string(),
    /** `current`, `preview` or `deprecated`, so far. */
    status: z.string(),
    pricingOnly: z.boolean().optional(),
    apiEquivalentModel: z.string().optional(),
    pricingAliases: z.array(z.string()).optional(),
    pricing: PricingSchema.nullish(),
    pricingPeriods: z.array(PricingSchema).optional(),
  }),
);
export type CatalogModel = z.infer<typeof CatalogModelSchema>;

const ObservedModelSchema = z.object({
  provider: z.string(),
  model: z.string(),
  last_seen_at: IsoDateTimeSchema,
  ...TotalsShape,
  ...LatencyShape,
  /** Null when the catalog has no entry, so the requests cannot be priced. */
  catalog_id: NullableTextSchema,
});
export type ObservedModel = z.infer<typeof ObservedModelSchema>;

export const CatalogReportSchema = z.object({
  models: z.array(CatalogModelSchema),
  observed_30d: z.array(ObservedModelSchema),
});
export type CatalogReport = z.infer<typeof CatalogReportSchema>;

export const PlanSchema = z.object({
  provider: RecordedProviderSchema,
  plan_name: z.string(),
  monthly_fee_usd: z.number(),
  included_api_credit_usd: z.number(),
  credit_rollover: z.boolean(),
  credit_ttl_months: z.number().int().nullable(),
  billing_cycle_day: z.number().int(),
  complimentary_flagship_daily_tokens: CountSchema,
  complimentary_mini_daily_tokens: CountSchema,
  updated_at: IsoDateTimeSchema,
});
export type Plan = z.infer<typeof PlanSchema>;

export const GrantSchema = z.object({
  id: z.uuid(),
  provider: RecordedProviderSchema,
  grant_type: z.enum(["monthly_subscription", "prepaid", "promo"]),
  amount_usd: z.number(),
  granted_at: IsoDateTimeSchema,
  expires_at: IsoDateTimeSchema.nullable(),
  note: z.string(),
});
export type Grant = z.infer<typeof GrantSchema>;

const PositionShape = {
  gross_catalog_usd: z.number(),
  gateway_api_usd: z.number(),
  complimentary_savings_usd: z.number(),
  /** Null until the provider has reported a complete bill. */
  provider_billed_usd: z.number().nullable(),
  provider_reported_usd: z.number().nullable().optional(),
  reconciliation_delta_usd: z.number().nullable(),
  included_credit_available_usd: z.number(),
  included_credit_applied_usd: z.number(),
  included_credit_remaining_usd: z.number(),
  purchased_credit_applied_usd: z.number().optional(),
  purchased_credit_remaining_usd: z.number().optional(),
  net_cash_api_usd: z.number(),
  subscription_fee_usd: z.number(),
  subscription_api_equiv_usd: z.number(),
  subscription_roi_multiplier: z.number().nullable(),
};
const FinancePositionSchema = z.object(PositionShape);
export type FinancePosition = z.infer<typeof FinancePositionSchema>;

const ProviderPositionSchema = z.object({
  provider: z.string(),
  ...PositionShape,
  plan: PlanSchema.nullable(),
  credits: z.array(GrantSchema.extend({ remaining_usd: z.number() })),
  complimentary_today: z
    .object({
      flagship_tokens: CountSchema,
      flagship_limit: CountSchema,
      mini_tokens: CountSchema,
      mini_limit: CountSchema,
    })
    .nullable(),
});
export type ProviderPosition = z.infer<typeof ProviderPositionSchema>;

export const FinanceSummarySchema = z.object({
  since: z.iso.date(),
  until: z.iso.date(),
  total: FinancePositionSchema,
  providers: z.array(ProviderPositionSchema),
});
export type FinanceSummary = z.infer<typeof FinanceSummarySchema>;

/** One provider's day. A day without use or a bill has no row. */
export const FinanceDaySchema = z.object({
  day: z.iso.date(),
  provider: z.string(),
  gateway_api_usd: z.number(),
  /** Null until the provider has reported the whole day. */
  provider_billed_usd: z.number().nullable(),
  is_complete: z.boolean(),
  included_credit_applied_usd: z.number(),
  purchased_credit_applied_usd: z.number().optional(),
  /** Below zero after a refund. */
  net_cash_api_usd: z.number(),
});
export type FinanceDay = z.infer<typeof FinanceDaySchema>;

export const FleetHostSchema = z.object({
  host: z.string(),
  /** Null when the host sends traffic but has never reported itself. */
  heartbeat: z
    .object({
      toolkit_version: z.string(),
      proxy_enabled: z.boolean(),
      ca_not_after: IsoDateTimeSchema.nullable(),
      installed_clis: z.array(z.string()),
      last_seen_at: IsoDateTimeSchema,
    })
    .nullable(),
  harnesses: z.array(
    z.object({
      caller: z.string(),
      provider: z.string(),
      last_seen_at: IsoDateTimeSchema,
      request_count: CountSchema,
    }),
  ),
});
export type FleetHost = z.infer<typeof FleetHostSchema>;

export const AuditEntrySchema = z.object({
  id: z.uuid(),
  actor: z.string(),
  action: z.string(),
  resource_type: z.string(),
  resource_id: z.string(),
  diff: z.unknown(),
  created_at: IsoDateTimeSchema,
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;
