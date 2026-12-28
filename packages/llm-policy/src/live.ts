import { z } from "zod";
import { SharedBudgetEnforcementSchema } from "./schema.ts";

/** The fields of the gateway's admin responses that a plan compares. */
const BudgetFieldsSchema = z.object({
  id: z.string(),
  period: z.enum(["daily", "weekly", "monthly"]),
  soft_limit_usd: z.number().nullable(),
  hard_limit_usd: z.number(),
});
export type BudgetPeriod = z.infer<typeof BudgetFieldsSchema>["period"];

/** `GET /admin/v1/keys`. It lists disabled keys, which keep their name, but not deleted ones. */
export const LiveVirtualKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  workload: z.string(),
  owner: z.string(),
  description: z.string().default(""),
  allowed_providers: z.array(z.string()),
  allowed_models: z.array(z.string()),
  rpm_limit: z.number().nullable(),
  tpm_limit: z.number().nullable(),
  enabled: z.boolean(),
  last_used_at: z.string().nullish(),
});
export type LiveVirtualKey = z.infer<typeof LiveVirtualKeySchema>;

/** `GET /admin/v1/budgets` */
export const LiveKeyBudgetSchema = BudgetFieldsSchema.extend({
  virtual_key_id: z.string(),
});
export type LiveKeyBudget = z.infer<typeof LiveKeyBudgetSchema>;

/** `GET /admin/v1/shared-budgets`. A null provider caps all of them together. */
export const LiveSharedBudgetSchema = BudgetFieldsSchema.extend({
  provider: z.string().nullable(),
  enforcement: SharedBudgetEnforcementSchema.optional(),
});
export type LiveSharedBudget = z.infer<typeof LiveSharedBudgetSchema>;

export type LiveVirtualKeysState = {
  readonly keys: readonly LiveVirtualKey[];
  readonly budgets: readonly LiveKeyBudget[];
  readonly sharedBudgets: readonly LiveSharedBudget[];
};
