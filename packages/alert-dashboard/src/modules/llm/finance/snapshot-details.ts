import { z } from "zod";

import { ProviderSchema } from "#modules/llm/schema.ts";

const BalanceSnapshotSourceSchema = z.enum([
  "console",
  "statement",
  "provider_api",
]);

const SnapshotDetailsShape = {
  account_id: z.string().trim().min(1).max(200),
  observed_at: z.iso.datetime(),
  balance_usd: z.number().nonnegative(),
  source: z.enum(["console", "statement"]),
  expires_at: z.iso.datetime().nullable().optional(),
  through_date: z.iso.date().nullable().optional(),
  included_usd: z.number().nonnegative().nullish(),
  purchased_usd: z.number().nonnegative().nullish(),
  grant_usd: z.number().positive().nullish(),
  grant_date: z.iso.date().nullish(),
  auto_reload: z.boolean().nullish(),
  purchased_grants: z
    .array(
      z.strictObject({
        remaining_usd: z.number().nonnegative(),
        granted_on: z.iso.date().nullish(),
        expires_on: z.iso.date().nullish(),
      }),
    )
    .nullish(),
};
export const BalanceSnapshotInputSchema = z.strictObject({
  provider: ProviderSchema,
  ...SnapshotDetailsShape,
});
export type BalanceSnapshotInput = z.infer<typeof BalanceSnapshotInputSchema>;

export const BalanceSnapshotSchema = BalanceSnapshotInputSchema.extend({
  id: z.uuid(),
  source: BalanceSnapshotSourceSchema,
  estimate_usd: z.number().nullable(),
  difference_usd: z.number().nullable(),
}).strip();
export type BalanceSnapshot = z.infer<typeof BalanceSnapshotSchema>;
