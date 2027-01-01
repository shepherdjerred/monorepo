import { t } from "@shepherdjerred/finance/server/trpc.ts";
export const investmentsRouter = t.router({
  get: t.procedure.query(({ ctx }) => ctx.store.investments.get()),
});
