import { z } from "zod";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const NonEmptyTextSchema = z.string().trim().min(1);
const JsonRecordSchema = z.record(z.string(), z.unknown());

export const ProviderSchema = z.enum([
  "openai",
  "anthropic",
  "google",
  "groq",
  "xai",
  "meta",
]);
export type Provider = z.infer<typeof ProviderSchema>;

// Historical provider labels are valid on read endpoints only.
export const RecordedProviderSchema = ProviderSchema.or(
  z.enum(["moonshot", "kimi"]),
);

export const BillingModeSchema = z.enum(["api", "subscription"]);
export type BillingMode = z.infer<typeof BillingModeSchema>;

export const VirtualKeyRecordSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  key_prefix: z.string(),
  key_hash: z.string().optional(),
  workload: z.string(),
  owner: z.string(),
  allowed_providers: z.array(z.string()),
  allowed_models: z.array(z.string()),
  rpm_limit: z.number().int().nullable(),
  tpm_limit: z.number().int().nullable(),
  enabled: z.boolean(),
  created_at: IsoDateTimeSchema,
  revoked_at: IsoDateTimeSchema.nullable(),
});
export type VirtualKeyRecord = z.infer<typeof VirtualKeyRecordSchema>;

export const CreateVirtualKeyInputSchema = z.object({
  name: NonEmptyTextSchema,
  workload: NonEmptyTextSchema,
  owner: NonEmptyTextSchema,
  allowed_providers: z.array(NonEmptyTextSchema),
  allowed_models: z.array(NonEmptyTextSchema),
  rpm_limit: z.number().int().positive().nullish(),
  tpm_limit: z.number().int().positive().nullish(),
});
export type CreateVirtualKeyInput = z.infer<typeof CreateVirtualKeyInputSchema>;

export const CreateVirtualKeyResponseSchema = z.object({
  key: VirtualKeyRecordSchema,
  plaintext_key: z.string().min(1),
});

export const ToggleKeyRequestSchema = z.object({
  enabled: z.boolean().nullish(),
});
export type ToggleKeyRequest = z.infer<typeof ToggleKeyRequestSchema>;

export const ToggleKeyResponseSchema = z.object({
  id: z.uuid(),
  enabled: z.boolean(),
});

export const BudgetPeriodSchema = z.enum(["daily", "weekly", "monthly"]);
export type BudgetPeriod = z.infer<typeof BudgetPeriodSchema>;

export const BudgetPolicySchema = z
  .object({
    id: z.uuid(),
    virtual_key_id: z.uuid(),
    period: BudgetPeriodSchema,
    soft_limit_usd: z.number().nonnegative().nullable(),
    hard_limit_usd: z.number().nonnegative(),
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema,
  })
  .refine(
    (val) =>
      val.soft_limit_usd == null || val.soft_limit_usd <= val.hard_limit_usd,
    {
      message: "Soft limit cannot exceed hard limit",
      path: ["soft_limit_usd"],
    },
  );
export type BudgetPolicy = z.infer<typeof BudgetPolicySchema>;

export const UpsertBudgetRequestSchema = z
  .object({
    virtual_key_id: z.uuid(),
    period: BudgetPeriodSchema,
    soft_limit_usd: z.number().nonnegative().nullish(),
    hard_limit_usd: z.number().nonnegative(),
  })
  .refine(
    (val) =>
      val.soft_limit_usd == null || val.soft_limit_usd <= val.hard_limit_usd,
    {
      message: "Soft limit cannot exceed hard limit",
      path: ["soft_limit_usd"],
    },
  );
export type UpsertBudgetRequest = z.infer<typeof UpsertBudgetRequestSchema>;

export const ModelAliasSchema = z.object({
  alias: z.string().min(1),
  target_provider: RecordedProviderSchema,
  target_model: z.string().min(1),
  fallback_provider: RecordedProviderSchema.nullable(),
  fallback_model: z.string().nullable(),
  enabled: z.boolean(),
  updated_at: IsoDateTimeSchema,
});
export type ModelAlias = z.infer<typeof ModelAliasSchema>;

export const AliasSlugSchema = z.string().regex(/^[\w.-]+$/u);

export const UpsertAliasRequestSchema = z.object({
  alias: AliasSlugSchema,
  target_provider: ProviderSchema,
  target_model: NonEmptyTextSchema,
  fallback_provider: ProviderSchema.nullish(),
  fallback_model: NonEmptyTextSchema.nullish(),
  enabled: z.boolean().nullish(),
});
export type UpsertAliasRequest = z.infer<typeof UpsertAliasRequestSchema>;

export const KillSwitchScopeSchema = z.enum([
  "global",
  "provider",
  "model",
  "virtual_key",
]);
export type KillSwitchScope = z.infer<typeof KillSwitchScopeSchema>;

export const KillSwitchSchema = z.object({
  id: z.uuid(),
  scope: KillSwitchScopeSchema,
  target: z.string(),
  reason: z.string(),
  active: z.boolean(),
  updated_at: IsoDateTimeSchema,
});
export type KillSwitch = z.infer<typeof KillSwitchSchema>;

export const UpsertKillSwitchRequestSchema = z.object({
  scope: KillSwitchScopeSchema,
  target: NonEmptyTextSchema,
  reason: z.string().nullish(),
  active: z.boolean(),
});
export type UpsertKillSwitchRequest = z.infer<
  typeof UpsertKillSwitchRequestSchema
>;

export const QuotaWindowSchema = z.object({
  window_id: z.string(),
  window_label: z.string(),
  window_kind: z.string(),
  used_percent: z.number().nullable().default(null),
  resets_at: IsoDateTimeSchema.nullable(),
});
export type QuotaWindow = z.infer<typeof QuotaWindowSchema>;

export const QuotaSnapshotSchema = z.object({
  provider: RecordedProviderSchema.or(z.literal("cursor")),
  account_key: z.string(),
  source_cli: z.string(),
  host: z.string(),
  plan_tier: z.string().nullable(),
  credits_balance: z
    .union([z.string(), z.number()])
    .nullable()
    .optional()
    .transform((val) => {
      if (val === null || val === undefined) return null;
      if (typeof val === "number") {
        return Number.isFinite(val) ? `$${String(val)}` : null;
      }
      const trimmed = val.trim();
      return trimmed === "" ? null : trimmed;
    }),
  windows: z.array(QuotaWindowSchema),
  captured_at: IsoDateTimeSchema,
});
export type QuotaSnapshot = z.infer<typeof QuotaSnapshotSchema>;

export const ProviderPrioritySchema = z.object({
  provider: RecordedProviderSchema,
  priority: z.number().int(),
  updated_at: IsoDateTimeSchema,
});
export type ProviderPriority = z.infer<typeof ProviderPrioritySchema>;

export const SetPriorityRequestSchema = z.object({
  provider: ProviderSchema,
  priority: z.number().int(),
});
export type SetPriorityRequest = z.infer<typeof SetPriorityRequestSchema>;

const TraceCostBasisSchema = z.enum([
  "unknown",
  "catalog",
  "provider_reported",
  "api_equivalent",
  "recorded",
  "not_applicable",
]);

export const TraceArchiveRowSchema = z.object({
  trace_id: z.string().min(1),
  span_id: z.string().min(1),
  parent_span_id: z.string().nullable(),
  billing_mode: BillingModeSchema,
  provider: RecordedProviderSchema,
  model: z.string(),
  caller: z.string(),
  host: z.string(),
  session_id: z.string().nullable(),
  subject_kind: z.string().nullable(),
  subject_id: z.string().nullable(),
  archive_bucket: z.string(),
  archive_key: z.string(),
  sha256: z.string(),
  compressed_bytes: z.number().int(),
  uncompressed_bytes: z.number().int(),
  input_tokens: z.number().int(),
  output_tokens: z.number().int(),
  cost_usd: z.number(),
  cost_basis: TraceCostBasisSchema.nullish(),
  cost_basis_model: z.string().nullish(),
  status_code: z.number().int(),
  started_at: IsoDateTimeSchema,
});
export type TraceArchiveRow = z.infer<typeof TraceArchiveRowSchema>;

export const SpendSummaryRowSchema = z.object({
  caller: z.string(),
  provider: z.string(),
  billing_mode: BillingModeSchema,
  total_cost_usd: z.number(),
  total_input_tokens: z.number().int(),
  total_output_tokens: z.number().int(),
  request_count: z.number().int(),
  unpriced_request_count: z.number().int().nonnegative().optional(),
});
export type SpendSummaryRow = z.infer<typeof SpendSummaryRowSchema>;

/** One UTC day of gateway spend for a provider and billing mode (`GET /admin/v1/spend/daily`). */
export const DailySpendRowSchema = z.object({
  day: z.iso.date(),
  provider: z.string(),
  billing_mode: BillingModeSchema,
  cost_usd: z.number(),
  input_tokens: z.number().int(),
  output_tokens: z.number().int(),
  request_count: z.number().int(),
  unpriced_request_count: z.number().int().nonnegative().optional(),
});
export type DailySpendRow = z.infer<typeof DailySpendRowSchema>;

export const TracePayloadHydrationSourceSchema = z.enum([
  "archive",
  "tempo",
  "both",
  "none",
]);

export const TracePayloadHydrationSchema = z.object({
  trace_id: z.string().min(1),
  source: TracePayloadHydrationSourceSchema,
  archive_object: JsonRecordSchema.nullable(),
  tempo_trace: JsonRecordSchema.nullable(),
  summary: TraceArchiveRowSchema.nullable(),
});
export type TracePayloadHydration = z.infer<typeof TracePayloadHydrationSchema>;

export const TraceIdParamSchema = z.string().regex(/^[0-9a-f-]{8,64}$/iu);

export const BudgetsQuerySchema = z.object({
  key_id: z.uuid().optional(),
});

export const TracesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(1000).optional(),
  provider: RecordedProviderSchema.optional(),
  billing_mode: BillingModeSchema.optional(),
  caller: NonEmptyTextSchema.optional(),
  session_id: NonEmptyTextSchema.optional(),
});
export type TracesQuery = z.infer<typeof TracesQuerySchema>;

export const SpendQuerySchema = z.object({
  since: IsoDateTimeSchema.optional(),
});
export type SpendQuery = z.infer<typeof SpendQuerySchema>;

export const DailySpendQuerySchema = z.object({
  since: IsoDateTimeSchema.optional(),
  until: IsoDateTimeSchema.optional(),
});
export type DailySpendQuery = z.infer<typeof DailySpendQuerySchema>;

export const ArchiveKeyQuerySchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine(
    (value) => !value.startsWith("/") && !value.split("/").includes(".."),
    "archive_key must be a safe relative object key",
  );
