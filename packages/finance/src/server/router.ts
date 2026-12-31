import { initTRPC, TRPCError } from "@trpc/server";
import { z } from "zod";
import { parseDollarsToCents } from "@shepherdjerred/finance/engine/money.ts";
import type { AccountAdmin } from "./ledger/accounts-admin.ts";
import type { FinanceStore } from "./store.ts";

export type TrpcContext = {
  readonly store: FinanceStore;
};

const t = initTRPC.context<TrpcContext>().create();

function requireAccountAdmin(ctx: TrpcContext): AccountAdmin {
  if (ctx.store.accountAdmin === undefined) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Account corrections need a database",
    });
  }
  return ctx.store.accountAdmin;
}

const SplitInputSchema = z.object({
  id: z.string().min(1),
  item: z.string().min(1),
  sku: z.string(),
  category: z.string().min(1),
  amount: z.number().nonnegative(),
});

const CashFlowPeriodSchema = z.enum(["dec", "q4", "fy"]);

export const appRouter = t.router({
  overview: t.router({
    get: t.procedure.query(async ({ ctx }) => await ctx.store.getOverview()),
  }),

  accounts: t.router({
    list: t.procedure
      .input(
        z
          .object({
            rescuedOnly: z.boolean().optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => await ctx.store.listAccounts(input)),

    /** Every account, including closed and excluded ones. */
    all: t.procedure.query(({ ctx }) => requireAccountAdmin(ctx).list()),

    setStatus: t.procedure
      .input(
        z.object({
          id: z.string().min(1),
          status: z.enum(["active", "closed", "excluded"]),
          reason: z.string().trim().min(1).max(200),
        }),
      )
      .mutation(({ ctx, input }) => requireAccountAdmin(ctx).setStatus(input)),

    setBalance: t.procedure
      .input(
        z.object({
          id: z.string().min(1),
          /** Dollars, e.g. "-1234.56". A string keeps the cents exact. */
          balance: z.string().regex(/^-?\d{1,12}(?:\.\d{1,2})?$/u),
          date: z.iso.date(),
        }),
      )
      .mutation(({ ctx, input }) =>
        requireAccountAdmin(ctx).setBalance({
          id: input.id,
          balanceCents: parseDollarsToCents(input.balance),
          date: input.date,
        }),
      ),

    merge: t.procedure
      .input(z.object({ fromId: z.string().min(1), intoId: z.string().min(1) }))
      .mutation(({ ctx, input }) => requireAccountAdmin(ctx).merge(input)),
  }),

  transactions: t.router({
    list: t.procedure
      .input(
        z
          .object({
            accountId: z.string().optional(),
            status: z
              .enum(["all", "review", "auto", "approved", "splits", "enriched"])
              .optional(),
            category: z.string().optional(),
            search: z.string().optional(),
            limit: z.number().int().min(1).max(500).optional(),
          })
          .optional(),
      )
      .query(async ({ ctx, input }) => await ctx.store.listTransactions(input)),

    approve: t.procedure
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        try {
          return await ctx.store.approveTransaction(input.id);
        } catch (error) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }),

    undo: t.procedure.mutation(
      async ({ ctx }) => await ctx.store.undoLastAction(),
    ),

    flagReview: t.procedure
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        try {
          return await ctx.store.flagTransactionForReview(input.id);
        } catch (error) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }),

    saveSplits: t.procedure
      .input(
        z.object({
          id: z.string().min(1),
          splits: z.array(SplitInputSchema).min(1),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        try {
          return await ctx.store.saveTransactionSplits(input.id, input.splits);
        } catch (error) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }),

    approveHighConfidence: t.procedure
      .input(
        z
          .object({
            minConfidence: z.number().min(0).max(1).optional(),
          })
          .optional(),
      )
      .mutation(
        async ({ ctx, input }) =>
          await ctx.store.approveHighConfidence(input?.minConfidence),
      ),
  }),

  cashflow: t.router({
    get: t.procedure
      .input(
        z
          .object({
            period: CashFlowPeriodSchema.default("dec"),
          })
          .optional(),
      )
      .query(
        async ({ ctx, input }) =>
          await ctx.store.getCashFlow(input?.period ?? "dec"),
      ),
  }),

  budgets: t.router({
    get: t.procedure.query(async ({ ctx }) => await ctx.store.getBudgets()),

    updateTarget: t.procedure
      .input(
        z.object({
          id: z.string().min(1),
          budget: z.number().min(0),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        try {
          return await ctx.store.updateBudgetTarget(input.id, input.budget);
        } catch (error) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }),
  }),

  recurring: t.router({
    list: t.procedure.query(async ({ ctx }) => await ctx.store.listRecurring()),
  }),

  rules: t.router({
    list: t.procedure.query(async ({ ctx }) => await ctx.store.listRules()),

    toggle: t.procedure
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        try {
          return await ctx.store.toggleRule(input.id);
        } catch (error) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }),

    saveHints: t.procedure
      .input(z.object({ hintsText: z.string() }))
      .mutation(
        async ({ ctx, input }) => await ctx.store.saveHints(input.hintsText),
      ),
  }),

  sync: t.router({
    status: t.procedure.query(
      async ({ ctx }) => await ctx.store.getSyncStatus(),
    ),
    verifyAll: t.procedure.mutation(
      async ({ ctx }) => await ctx.store.verifyAllAdapters(),
    ),
  }),
});

export type AppRouter = typeof appRouter;
