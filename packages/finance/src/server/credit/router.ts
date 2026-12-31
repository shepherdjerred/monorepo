import { BUREAUS } from "@shepherdjerred/finance/engine/credit-scores.ts";
import { t } from "@shepherdjerred/finance/server/trpc.ts";
import { z } from "zod";

const ScoreSchema = z.object({
  bureau: z.enum(BUREAUS),
  model: z.string().trim().min(1).max(60),
  score: z.number().int(),
  asOf: z.iso.date(),
  source: z.string().trim().min(1).max(100).nullable(),
});

export const creditRouter = t.router({
  get: t.procedure.query(({ ctx }) => ctx.store.credit.get()),

  add: t.procedure
    .input(z.object({ scores: z.array(ScoreSchema).min(1).max(20) }))
    .mutation(({ ctx, input }) =>
      ctx.store.credit.record("manual", input.scores),
    ),

  correct: t.procedure
    .input(ScoreSchema.extend({ id: z.string().min(1) }))
    .mutation(({ ctx, input: { id, ...score } }) =>
      ctx.store.credit.correct(id, score),
    ),

  remove: t.procedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(({ ctx, input }) => ctx.store.credit.remove(input.id)),
});
