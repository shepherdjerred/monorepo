import { createConsoleTRPC } from "@shepherdjerred/console-server";
import {
  ScoutNotificationAttemptSchema,
  ScoutNotificationClaimSchema,
  ScoutNotificationSettlementSchema,
  ScoutRejectionSchema,
} from "@shepherdjerred/ops-model/support/scout-notifications.ts";
import { requireAdapter, requireScoutNotificationWorker } from "#src/access.ts";
import { perform, type Context } from "./context.ts";

const { router, publicProcedure } = createConsoleTRPC<Context>();

export const scoutNotificationRouter = router({
  reject: publicProcedure
    .input(ScoutRejectionSchema)
    .mutation(({ ctx, input }) => {
      requireAdapter(ctx.identity, {
        product: "scout",
        environment: input.environment,
        channel: "scout-discord",
      });
      return perform(() => ctx.store.scoutNotifications.reject(input));
    }),
  claim: publicProcedure
    .input(ScoutNotificationClaimSchema)
    .mutation(({ ctx, input }) => {
      requireScoutNotificationWorker(ctx.identity, input.environment);
      return perform(() =>
        ctx.store.scoutNotifications.claim(input.environment),
      );
    }),
  check: publicProcedure
    .input(ScoutNotificationAttemptSchema)
    .query(({ ctx, input }) => {
      requireScoutNotificationWorker(ctx.identity, input.environment);
      return perform(() => ctx.store.scoutNotifications.check(input));
    }),
  settle: publicProcedure
    .input(ScoutNotificationSettlementSchema)
    .mutation(({ ctx, input }) => {
      requireScoutNotificationWorker(ctx.identity, input.environment);
      return perform(() => ctx.store.scoutNotifications.settle(input));
    }),
});
