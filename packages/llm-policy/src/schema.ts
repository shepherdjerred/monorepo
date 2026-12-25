import { z } from "zod";

export const PROVIDERS = ["openai", "anthropic", "google", "groq"] as const;
const ProviderSchema = z.enum(PROVIDERS);

const LimitsSchema = z
  .strictObject({
    softUsd: z.number().positive(),
    hardUsd: z.number().positive(),
  })
  .refine((limits) => limits.softUsd < limits.hardUsd, {
    error: "softUsd must be below hardUsd",
  });
export type BudgetLimits = z.infer<typeof LimitsSchema>;

const BudgetsSchema = z
  .strictObject({ daily: LimitsSchema, monthly: LimitsSchema })
  .refine((budgets) => budgets.daily.hardUsd <= budgets.monthly.hardUsd, {
    error: "the daily hard limit must not exceed the monthly one",
  });

const KeyNameSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);

/** A key may have only one of the two; the other period then has no limit. */
const KeyBudgetsSchema = z
  .strictObject({
    daily: LimitsSchema.optional(),
    monthly: LimitsSchema.optional(),
  })
  .refine((budgets) => (budgets.daily ?? budgets.monthly) !== undefined, {
    error: "a key needs a daily or a monthly budget",
  })
  .refine(
    ({ daily, monthly }) =>
      daily === undefined ||
      monthly === undefined ||
      daily.hardUsd <= monthly.hardUsd,
    { error: "the daily hard limit must not exceed the monthly one" },
  );

/** An exact model ID, or a prefix that ends in `*`, as the gateway matches them. */
const ModelPatternSchema = z
  .string()
  .regex(/^[^\s*]+\*?$/u, "must be a model ID or a prefix ending in *");

const VirtualKeySchema = z
  .strictObject({
    name: KeyNameSchema,
    workload: z.string().min(1),
    owner: z.string().min(1),
    description: z.string().min(1),
    providers: z.array(ProviderSchema).min(1),
    /** `"all"` is spelled out, because the gateway reads an empty list as no limit. */
    models: z.union([z.literal("all"), z.array(ModelPatternSchema).min(1)]),
    rpmLimit: z.int().positive(),
    tpmLimit: z.int().positive(),
    /**
     * The busiest minute the gateway recorded for this workload's caller. Callers
     * that share a process share a peak. Null when nothing was measured.
     */
    measuredPeak: z
      .strictObject({
        caller: z.string().min(1),
        rpm: z.int().positive(),
        tpm: z.int().positive(),
      })
      .nullable(),
    budgets: KeyBudgetsSchema,
    /** Where a new key's secret goes: a homelab vault item title or ID, and its field. */
    onePassword: z.strictObject({
      item: z.string().min(1),
      field: z.string().regex(/^[A-Z][A-Z0-9_]*$/u),
    }),
    /** A decision this key waits for. Until it is removed, reconcile leaves the key alone. */
    cutoverBlocker: z.string().min(1).optional(),
  })
  .refine(
    ({ measuredPeak, rpmLimit, tpmLimit }) =>
      measuredPeak === null ||
      (rpmLimit >= 2 * measuredPeak.rpm && tpmLimit >= 2 * measuredPeak.tpm),
    { error: "rate limits must be at least twice the measured peak" },
  )
  .refine((key) => new Set(key.providers).size === key.providers.length, {
    error: "providers must be unique",
  })
  .refine(
    (key) =>
      key.models === "all" || new Set(key.models).size === key.models.length,
    { error: "models must be unique" },
  );
export type VirtualKeyDeclaration = z.infer<typeof VirtualKeySchema>;

const SharedBudgetSchema = z.strictObject({
  /** `"all"` caps every provider together. */
  scope: z.enum(["all", ...PROVIDERS]),
  budgets: BudgetsSchema,
});
export type SharedBudgetDeclaration = z.infer<typeof SharedBudgetSchema>;

const LegacyKeySchema = z.strictObject({
  name: KeyNameSchema,
  /** What still uses the key, so that a reader knows when it can go. */
  reason: z.string().min(1),
});

function hasUnique<T>(items: readonly T[], key: (item: T) => string): boolean {
  return new Set(items.map((item) => key(item))).size === items.length;
}

export const VirtualKeysDesiredStateSchema = z
  .strictObject({
    sharedBudgets: z.array(SharedBudgetSchema),
    keys: z.array(VirtualKeySchema),
    /**
     * Live keys that declared keys will replace. A plan names them, and neither
     * reconcile nor `--prune` touches them. Remove the entry to let a prune
     * delete the key.
     */
    legacyKeys: z.array(LegacyKeySchema),
  })
  .refine(
    (state) =>
      hasUnique([...state.keys, ...state.legacyKeys], (key) => key.name),
    { error: "declared and legacy key names must be unique" },
  )
  .refine(
    (state) =>
      hasUnique(
        state.keys,
        (key) => `${key.onePassword.item}/${key.onePassword.field}`,
      ),
    { error: "two keys must not share a 1Password field" },
  )
  .refine((state) => hasUnique(state.sharedBudgets, (entry) => entry.scope), {
    error: "shared budget scopes must be unique",
  });
export type VirtualKeysDesiredState = z.infer<
  typeof VirtualKeysDesiredStateSchema
>;
