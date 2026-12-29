/** Query strings and bodies that Hub accepts before it calls the gateway. */
import { z } from "zod";

import {
  BillingModeSchema,
  IsoDateTimeSchema,
  MAX_RATE_LIMIT,
  NonEmptyTextSchema,
  ProviderSchema,
  RecordedProviderSchema,
} from "#modules/llm/schema.ts";
import { SpendGroupBySchema } from "#modules/llm/reports/schema.ts";

const SpendFilterShape = {
  since: IsoDateTimeSchema.optional(),
  until: IsoDateTimeSchema.optional(),
  provider: RecordedProviderSchema.optional(),
  billing_mode: BillingModeSchema.optional(),
  host: NonEmptyTextSchema.optional(),
  caller: NonEmptyTextSchema.optional(),
  model: NonEmptyTextSchema.optional(),
};

export const SpendReportQuerySchema = z.object({
  ...SpendFilterShape,
  group_by: SpendGroupBySchema.optional(),
});

export const SessionsQuerySchema = z.object({
  ...SpendFilterShape,
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export const TurnsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(2000).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});

export const FinanceSummaryQuerySchema = z.object({
  since: z.iso.date().optional(),
  until: z.iso.date().optional(),
});

export const AuditLogQuerySchema = z.object({
  resource_type: NonEmptyTextSchema.optional(),
  resource_id: NonEmptyTextSchema.optional(),
  before: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(1000).optional(),
});

const RateLimitSchema = z.number().int().nonnegative().max(MAX_RATE_LIMIT);

/** Absent keeps the stored value; null clears it where the gateway allows. */
export const UpdateKeyRequestSchema = z.strictObject({
  description: z.string().optional(),
  tags: z.array(NonEmptyTextSchema).optional(),
  workload: NonEmptyTextSchema.optional(),
  owner: NonEmptyTextSchema.optional(),
  allowed_providers: z.array(NonEmptyTextSchema).optional(),
  allowed_models: z.array(NonEmptyTextSchema).optional(),
  rpm_limit: RateLimitSchema.nullable().optional(),
  tpm_limit: RateLimitSchema.nullable().optional(),
  expires_at: IsoDateTimeSchema.nullable().optional(),
});

const MAX_ROTATE_GRACE_SECONDS = 604_800;
export const RotateKeyRequestSchema = z.strictObject({
  grace_seconds: z
    .number()
    .int()
    .nonnegative()
    .max(MAX_ROTATE_GRACE_SECONDS)
    .optional(),
});

export const UpdatePlanRequestSchema = z.strictObject({
  plan_name: NonEmptyTextSchema.optional(),
  monthly_fee_usd: z.number().nonnegative().optional(),
  included_api_credit_usd: z.number().nonnegative().optional(),
  credit_rollover: z.boolean().optional(),
  credit_ttl_months: z.number().int().min(1).max(120).nullable().optional(),
  billing_cycle_day: z.number().int().min(1).max(28).optional(),
  complimentary_flagship_daily_tokens: z
    .number()
    .int()
    .nonnegative()
    .optional(),
  complimentary_mini_daily_tokens: z.number().int().nonnegative().optional(),
});

/** Monthly plan credit comes from the plan itself, so it cannot be added. */
export const CreateGrantRequestSchema = z.strictObject({
  provider: ProviderSchema,
  grant_type: z.enum(["prepaid", "promo"]),
  amount_usd: z.number().positive(),
  granted_at: IsoDateTimeSchema.optional(),
  expires_at: IsoDateTimeSchema.nullable().optional(),
  note: z.string().optional(),
});
