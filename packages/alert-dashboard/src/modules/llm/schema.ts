import { z } from "zod";

export const IsoDateTimeSchema = z.iso.datetime({ offset: true });
export const NonEmptyTextSchema = z.string().trim().min(1);
/** The gateway keeps limits a minute as 32-bit integers. */
export const MAX_RATE_LIMIT = 2_147_483_647;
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
  // Absent from gateways that predate live key usage, which reads as unknown.
  description: z.string().optional(),
  tags: z.array(z.string()).optional(),
  expires_at: IsoDateTimeSchema.nullish(),
  last_used_at: IsoDateTimeSchema.nullish(),
  rotated_at: IsoDateTimeSchema.nullish(),
  previous_key_expires_at: IsoDateTimeSchema.nullish(),
  spend_24h_usd: z.number().optional(),
  spend_mtd_usd: z.number().optional(),
  current_rpm: z.number().int().optional(),
  current_tpm: z.number().int().optional(),
});
export type VirtualKeyRecord = z.infer<typeof VirtualKeyRecordSchema>;

export const CreateVirtualKeyInputSchema = z.object({
  name: NonEmptyTextSchema,
  workload: NonEmptyTextSchema,
  owner: NonEmptyTextSchema,
  allowed_providers: z.array(NonEmptyTextSchema),
  allowed_models: z.array(NonEmptyTextSchema),
  rpm_limit: z.number().int().positive().max(MAX_RATE_LIMIT).nullish(),
  tpm_limit: z.number().int().positive().max(MAX_RATE_LIMIT).nullish(),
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

function softWithinHard(limits: {
  readonly soft_limit_usd?: number | null | undefined;
  readonly hard_limit_usd: number;
}): boolean {
  return (
    limits.soft_limit_usd == null ||
    limits.soft_limit_usd <= limits.hard_limit_usd
  );
}
const SOFT_LIMIT_ISSUE = {
  message: "Soft limit cannot exceed hard limit",
  path: ["soft_limit_usd"],
};

const BudgetRequestShape = {
  period: BudgetPeriodSchema,
  soft_limit_usd: z.number().nonnegative().nullish(),
  hard_limit_usd: z.number().nonnegative(),
};

/** Where a budget stands in its current period; only list responses carry it. */
const BudgetStandingShape = {
  spent_usd: z.number().optional(),
  reserved_usd: z.number().optional(),
  remaining_usd: z.number().optional(),
  utilization_ratio: z.number().optional(),
  resets_at: IsoDateTimeSchema.optional(),
  soft_exceeded: z.boolean().optional(),
};

export const BudgetPolicySchema = z
  .object({
    id: z.uuid(),
    virtual_key_id: z.uuid(),
    period: BudgetPeriodSchema,
    soft_limit_usd: z.number().nonnegative().nullable(),
    hard_limit_usd: z.number().nonnegative(),
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema,
    ...BudgetStandingShape,
  })
  .refine(softWithinHard, SOFT_LIMIT_ISSUE);
export type BudgetPolicy = z.infer<typeof BudgetPolicySchema>;

export const UpsertBudgetRequestSchema = z
  .object({
    virtual_key_id: z.uuid(),
    ...BudgetRequestShape,
  })
  .refine(softWithinHard, SOFT_LIMIT_ISSUE);
export type UpsertBudgetRequest = z.infer<typeof UpsertBudgetRequestSchema>;

/** One cap on API spend by every key together; no provider means all of them. */
export const SharedBudgetSchema = z.object({
  id: z.uuid(),
  provider: ProviderSchema.nullable(),
  period: BudgetPeriodSchema,
  soft_limit_usd: z.number().nonnegative().nullable(),
  hard_limit_usd: z.number().nonnegative(),
  created_at: IsoDateTimeSchema,
  updated_at: IsoDateTimeSchema,
  ...BudgetStandingShape,
  enforcement: z
    .object({
      warning_only: z.boolean(),
      billing_cycle_day: z.number().int().min(1).max(31).nullable(),
      billing_account_id: z.string().nullable(),
    })
    .optional(),
});
export type SharedBudget = z.infer<typeof SharedBudgetSchema>;

export const UpsertSharedBudgetRequestSchema = z
  .strictObject({
    provider: ProviderSchema.nullish(),
    ...BudgetRequestShape,
  })
  .refine(softWithinHard, SOFT_LIMIT_ISSUE);

export const MAX_FALLBACK_TARGETS = 5;
export const RETRYABLE_STATUSES = [429, 500, 502, 503, 529] as const;

export const ModelAliasSchema = z.object({
  alias: z.string().min(1),
  target_provider: RecordedProviderSchema,
  target_model: z.string().min(1),
  fallback_provider: RecordedProviderSchema.nullable(),
  fallback_model: z.string().nullable(),
  fallback_chain: z
    .array(
      z.object({ provider: RecordedProviderSchema, model: z.string().min(1) }),
    )
    .optional(),
  retry_on_statuses: z.array(z.number().int()).optional(),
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
  fallback_chain: z
    .array(z.object({ provider: ProviderSchema, model: NonEmptyTextSchema }))
    .max(MAX_FALLBACK_TARGETS)
    .optional(),
  retry_on_statuses: z.array(z.literal(RETRYABLE_STATUSES)).optional(),
  enabled: z.boolean().nullish(),
});
export type UpsertAliasRequest = z.infer<typeof UpsertAliasRequestSchema>;

export const KillSwitchScopeSchema = z.enum([
  "global",
  "provider",
  "model",
  "virtual_key",
]);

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

export const TraceCostBasisSchema = z.enum([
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
  launch_id: z.string().nullish(),
  hc_terminal: z.string().nullish(),
  agent_key: z.string().nullish(),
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

export const BalanceSnapshotSourceSchema = z.enum([
  "console",
  "statement",
  "provider_api",
]);

export const BalanceSnapshotInputSchema = z.strictObject({
  provider: ProviderSchema,
  account_id: z.string().trim().min(1).max(256),
  observed_at: z.iso.datetime(),
  balance_usd: z.number().nonnegative(),
  source: z.enum(["console", "statement"]),
  expires_at: z.iso.datetime().nullable().optional(),
  through_date: z.iso.date().nullable().optional(),
});
export type BalanceSnapshotInput = z.infer<typeof BalanceSnapshotInputSchema>;

export const BalanceSnapshotSchema = BalanceSnapshotInputSchema.extend({
  id: z.uuid(),
  source: BalanceSnapshotSourceSchema,
  estimate_usd: z.number().nullable(),
  difference_usd: z.number().nullable(),
}).strip();
export type BalanceSnapshot = z.infer<typeof BalanceSnapshotSchema>;

export const OpenAiComplimentarySchema = z.object({
  tokens: z.number().int().nonnegative().nullable(),
});

const TracePayloadHydrationSourceSchema = z.enum([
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
  /** Nothing was found, but the trace was too long to search to its end. */
  search_cut: z.boolean().optional(),
});
export type TracePayloadHydration = z.infer<typeof TracePayloadHydrationSchema>;

export const TraceIdParamSchema = z.string().regex(/^[0-9a-f-]{8,64}$/iu);

export const BudgetsQuerySchema = z.object({
  key_id: z.uuid().optional(),
});

/** A query name given once or repeated; any of the values may match. */
function oneOrMore<T extends z.ZodType>(value: T) {
  return z
    .union([value.transform((single) => [single]), z.array(value)])
    .optional();
}

/** What traces, facets, sessions and grouped spend all accept. */
export const TrafficFilterShape = {
  provider: oneOrMore(RecordedProviderSchema),
  billing_mode: oneOrMore(BillingModeSchema),
  caller: oneOrMore(NonEmptyTextSchema),
  model: oneOrMore(NonEmptyTextSchema),
  host: oneOrMore(NonEmptyTextSchema),
  cost_basis: oneOrMore(TraceCostBasisSchema),
  status_class: oneOrMore(z.enum(["1xx", "2xx", "3xx", "4xx", "5xx"])),
  status_min: z.coerce.number().int().min(100).max(599).optional(),
  status_max: z.coerce.number().int().min(100).max(599).optional(),
  unpriced_only: z.enum(["true", "false"]).optional(),
  since: IsoDateTimeSchema.optional(),
  until: IsoDateTimeSchema.optional(),
};
export const CursorSchema = z.string().trim().min(1).max(512).optional();

export const TracesQuerySchema = z.object({
  ...TrafficFilterShape,
  limit: z.coerce.number().int().min(1).max(1000).optional(),
  session_id: NonEmptyTextSchema.optional(),
  launch_id: NonEmptyTextSchema.optional(),
  agent_key: NonEmptyTextSchema.optional(),
  cursor: CursorSchema,
});

export const ArchiveKeyQuerySchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine(
    (value) => !value.startsWith("/") && !value.split("/").includes(".."),
    "archive_key must be a safe relative object key",
  );
