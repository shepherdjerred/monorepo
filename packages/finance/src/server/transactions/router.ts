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

  setFlagged: t.procedure
    .input(IdSchema.extend({ flagged: z.boolean() }))
    .mutation(({ ctx, input }) => ctx.store.edits.setFlagged(input)),

  saveSplits: t.procedure
    .input(IdSchema.extend({ splits: z.array(SplitInputSchema).min(1) }))
    .mutation(({ ctx, input }) => ctx.store.edits.saveSplits(input)),

  undo: t.procedure
    .input(z.object({ undoId: z.string().min(1) }))
    .mutation(({ ctx, input }) => ctx.store.edits.undo(input.undoId)),
});

export const reviewRouter = t.router({
  corrections: t.procedure.query(({ ctx }) => ctx.store.corrections.latest()),
  undoCorrections: t.procedure
    .input(IdSchema)
    .mutation(({ ctx, input }) => ctx.store.corrections.undo(input.id)),
  applyCorrections: t.procedure.mutation(({ ctx }) =>
    ctx.store.corrections.apply(),
  ),
  count: t.procedure.query(async ({ ctx }) => {
    const items = await ctx.store.transactions.actionable();
    return items.length;
  }),

  list: t.procedure.query(({ ctx }) => ctx.store.transactions.actionable()),

  acceptUsual: t.procedure
    .input(z.object({ ids: z.array(z.string().min(1)).min(1).max(1000) }))
    .mutation(({ ctx, input }) => ctx.store.edits.acceptUsual(input.ids)),

  /** Everything new since `markSeen`, filed or not. */
  recent: t.procedure.query(({ ctx }) => ctx.store.recent.get()),

  markSeen: t.procedure
    .input(
      z.object({
        until: z.iso.datetime(),
        latestIds: z.array(z.string().min(1)),
      }),
    )
    .mutation(({ ctx, input }) => ctx.store.recent.markSeen(input)),
});
