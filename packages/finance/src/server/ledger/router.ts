import { parseDollarsToCents } from "@shepherdjerred/finance/engine/money.ts";
import { t } from "@shepherdjerred/finance/server/trpc.ts";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { BillInput } from "./bill-types.ts";

export const MonthSchema = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/u);

export const monthsRouter = t.router({
  list: t.procedure.query(({ ctx }) => ctx.store.months.list()),

  get: t.procedure
    .input(z.object({ month: MonthSchema }))
    .query(async ({ ctx, input }) => {
      const found = await ctx.store.months.get(input.month);
      if (found === null) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `There is no history for ${input.month}`,
        });
      }
      return found;
    }),

  rows: t.procedure
    .input(
      z.object({
        month: MonthSchema,
        flow: z.enum([
          "income",
          "equity_sale",
          "spending",
          "debt_payment",
          "investment",
        ]),
        category: z.string().min(1).optional(),
      }),
    )
    .query(({ ctx, input }) => ctx.store.months.rows(input)),
});

/** The current month and up to ten years before it. */
const RangeSchema = z.number().int().min(1).max(120).nullable();

export const trendsRouter = t.router({
  get: t.procedure
    .input(z.object({ range: RangeSchema }))
    .query(({ ctx, input }) => ctx.store.trends.get(input.range)),
});

export const billsRouter = t.router({
  get: t.procedure.query(({ ctx }) => ctx.store.bills.get()),
  save: t.procedure
    .input(BillInput)
    .mutation(({ ctx, input }) => ctx.store.bills.save(input)),
});

export const accountsRouter = t.router({
  overview: t.procedure.query(({ ctx }) => ctx.store.accounts.overview()),

  get: t.procedure
    .input(z.object({ id: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const found = await ctx.store.accounts.get(input.id);
      if (found === null) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Account not found",
        });
      }
      return found;
    }),

  /** Every account, including closed and excluded ones. */
  all: t.procedure.query(({ ctx }) => ctx.store.accountAdmin.list()),

  setStatus: t.procedure
    .input(
      z.object({
        id: z.string().min(1),
        status: z.enum(["active", "closed", "excluded"]),
        reason: z.string().trim().min(1).max(200),
      }),
    )
    .mutation(({ ctx, input }) => ctx.store.accountAdmin.setStatus(input)),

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
      ctx.store.accountAdmin.setBalance({
        id: input.id,
        balanceCents: parseDollarsToCents(input.balance),
        date: input.date,
      }),
    ),

  setLimit: t.procedure
    .input(
      z.object({
        id: z.string().min(1),
        /** Dollars above zero, or null to forget the limit. */
        limit: z
          .string()
          .regex(/^\d{1,12}(?:\.\d{1,2})?$/u)
          .refine((limit) => Number(limit) > 0, "A limit is above zero")
          .nullable(),
        date: z.iso.date(),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.store.accountAdmin.setLimit({
        id: input.id,
        limitCents:
          input.limit === null ? null : parseDollarsToCents(input.limit),
        date: input.date,
      }),
    ),

  merge: t.procedure
    .input(z.object({ fromId: z.string().min(1), intoId: z.string().min(1) }))
    .mutation(({ ctx, input }) => ctx.store.accountAdmin.merge(input)),
});
