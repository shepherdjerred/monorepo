import { z } from "zod";
import { t } from "@shepherdjerred/finance/server/trpc.ts";
import { DecisionSchema, KeySchema, SettingSchema } from "./profiles.ts";

const Account = z.strictObject({ accountId: KeySchema });
export const benefitsRouter = t.router({
  overview: t.procedure
    .input(
      z.strictObject({
        year: z.int().min(1900).max(9999).optional(),
        membership: z.boolean().optional(),
      }),
    )
    .query(({ ctx, input }) =>
      ctx.store.benefits.overview(input.year, input.membership),
    ),
  save: t.procedure
    .input(Account.extend({ settings: SettingSchema }))
    .mutation(({ ctx, input }) =>
      ctx.store.benefits.save(input.accountId, input.settings),
    ),
  decide: t.procedure
    .input(Account.extend({ decision: DecisionSchema }))
    .mutation(({ ctx, input }) =>
      ctx.store.benefits.decide(input.accountId, input.decision),
    ),
  undo: t.procedure
    .input(Account.extend({ id: KeySchema }))
    .mutation(({ ctx, input }) =>
      ctx.store.benefits.undo(input.accountId, input.id),
    ),
});
