import { z } from "zod";

export const BalanceSnapshotSourceSchema = z.enum([
  "console",
  "statement",
  "provider_api",
]);

export const SnapshotDetailsShape = {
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
