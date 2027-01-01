import { investmentsRouter } from "./investments/router.ts";
import { equityRouter } from "./equity/router.ts";
import { z } from "zod";
import { benefitsRouter } from "./benefits/router.ts";
import { creditRouter } from "./credit/router.ts";
import { documentsRouter } from "./documents/router.ts";
import {
  accountsRouter,
  billsRouter,
  monthsRouter,
  trendsRouter,
} from "./ledger/router.ts";
import { reviewRouter, transactionsRouter } from "./transactions/router.ts";
import { t } from "./trpc.ts";

export const appRouter = t.router({
  investments: investmentsRouter,
  equity: equityRouter,
  months: monthsRouter,
  review: reviewRouter,
  trends: trendsRouter,
  credit: creditRouter,
  bills: billsRouter,
  benefits: benefitsRouter,
  accounts: accountsRouter,
  transactions: transactionsRouter,

  categories: t.router({
    list: t.procedure.query(({ ctx }) => ctx.store.listCategories()),
  }),

  rules: t.router({
    list: t.procedure.query(({ ctx }) => ctx.store.listRules()),

    toggle: t.procedure
      .input(z.object({ id: z.string().min(1) }))
      .mutation(({ ctx, input }) => ctx.store.toggleRule(input.id)),

    saveHints: t.procedure
      .input(z.object({ hintsText: z.string() }))
      .mutation(({ ctx, input }) => ctx.store.saveHints(input.hintsText)),
  }),

  documents: documentsRouter,

  sources: t.router({
    list: t.procedure.query(({ ctx }) => ctx.store.listSources()),
  }),
});

export type AppRouter = typeof appRouter;
