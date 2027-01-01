import { createConsoleTRPC } from "@shepherdjerred/console-server";
import { casePrincipal, requireOperator } from "#src/access.ts";
import type { Context } from "./context.ts";

const { router, publicProcedure } = createConsoleTRPC<Context>();

const caseProcedure = publicProcedure.use(({ ctx, type, next }) => {
  const actor = casePrincipal(ctx.identity, ctx.request, type === "mutation");
  return next({ ctx: { actor } });
});

const operatorProcedure = caseProcedure.use(({ ctx, next }) => {
  requireOperator(ctx.actor);
  return next();
});

export const supportProcedures = {
  router,
  publicProcedure,
  caseProcedure,
  operatorProcedure,
};
