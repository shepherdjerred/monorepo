import { MonthSchema } from "@shepherdjerred/finance/server/ledger/router.ts";
import { t } from "@shepherdjerred/finance/server/trpc.ts";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

const IdSchema = z.object({ id: z.string().min(1) });

const SplitInputSchema = z.object({
  id: z.string().min(1),
  item: z.string().trim().min(1).max(200),
  sku: z.string(),
  category: z.string().min(1),
  amount: z.number().nonnegative(),
});

export const transactionsRouter = t.router({
  list: t.procedure
    .input(
      z.object({
        search: z.string().max(200).optional(),
        accountId: z.string().optional(),
        category: z.string().optional(),
        month: MonthSchema.optional(),
        show: z.enum(["all", "review", "splits", "hidden"]).optional(),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      }),
    )
    .query(({ ctx, input }) => ctx.store.transactions.list(input)),

  get: t.procedure.input(IdSchema).query(async ({ ctx, input }) => {
    const found = await ctx.store.transactions.get(input.id);
    if (found === null) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Transaction not found",
      });
    }
    return found;
  }),

  approve: t.procedure
    .input(IdSchema)
    .mutation(({ ctx, input }) => ctx.store.edits.approve(input.id)),

  setCategory: t.procedure
    .input(IdSchema.extend({ category: z.string().min(1) }))
    .mutation(({ ctx, input }) => ctx.store.edits.setCategory(input)),

  setHidden: t.procedure
    .input(IdSchema.extend({ hidden: z.boolean() }))
    .mutation(({ ctx, input }) => ctx.store.edits.setHidden(input)),

  flagReview: t.procedure
    .input(IdSchema)
    .mutation(({ ctx, input }) => ctx.store.edits.flagReview(input.id)),

  saveSplits: t.procedure
    .input(IdSchema.extend({ splits: z.array(SplitInputSchema).min(1) }))
    .mutation(({ ctx, input }) => ctx.store.edits.saveSplits(input)),

  undo: t.procedure
    .input(z.object({ undoId: z.string().min(1) }))
    .mutation(({ ctx, input }) => ctx.store.edits.undo(input.undoId)),
});

export const reviewRouter = t.router({
  count: t.procedure.query(({ ctx }) => ctx.store.transactions.waitingCount()),

  list: t.procedure.query(({ ctx }) => ctx.store.transactions.queue()),

  acceptMatches: t.procedure
    .input(z.object({ ids: z.array(z.string().min(1)).min(1).max(1000) }))
    .mutation(({ ctx, input }) => ctx.store.edits.acceptMatches(input.ids)),
});
