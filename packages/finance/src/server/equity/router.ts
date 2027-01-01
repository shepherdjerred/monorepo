import { t } from "@shepherdjerred/finance/server/trpc.ts";

export const equityRouter = t.router({
  get: t.procedure.query(({ ctx }) => ctx.store.equity.get()),
});
