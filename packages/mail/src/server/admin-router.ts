import {
  createConsoleTRPC,
  type ConsoleTRPCContext,
} from "@shepherdjerred/console-server";
import {
  AdminMessageDetailSchema,
  AdminMessagesInputSchema,
  AdminMessagesResponseSchema,
  AdminOverviewResponseSchema,
  AdminRetryResponseSchema,
  MessageIdInputSchema,
} from "@shepherdjerred/mail/shared/contract.ts";
import { TRPCError } from "@trpc/server";
import {
  listFilter,
  readAdminOverview,
  retryAdminMessage,
  type AdminDependencies,
} from "./admin-operations.ts";

export type AdminContext = ConsoleTRPCContext & {
  readonly admin: AdminDependencies;
};

const { router, publicProcedure } = createConsoleTRPC<AdminContext>();

/**
 * The operator console's API on `:7370`. The procedures keep the REST admin
 * API's trust rule: the console port is reachable only through the Tailscale
 * ingress, so they are open to whoever reaches it.
 */
export const adminRouter = router({
  overview: publicProcedure
    .output(AdminOverviewResponseSchema)
    .query(async ({ ctx }) => readAdminOverview(ctx.admin)),
  messages: router({
    list: publicProcedure
      .input(AdminMessagesInputSchema)
      .output(AdminMessagesResponseSchema)
      .query(
        async ({ ctx, input }) =>
          await ctx.admin.store.listMessages(listFilter(input)),
      ),
    get: publicProcedure
      .input(MessageIdInputSchema)
      .output(AdminMessageDetailSchema)
      .query(async ({ ctx, input }) => {
        const detail = await ctx.admin.store.getMessageDetail(input.id);
        if (detail === null) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Message not found",
          });
        }
        return detail;
      }),
    retry: publicProcedure
      .input(MessageIdInputSchema)
      .output(AdminRetryResponseSchema)
      .mutation(async ({ ctx, input }) => {
        const outcome = await retryAdminMessage(ctx.admin, input.id);
        switch (outcome.kind) {
          case "ok": {
            return outcome.response;
          }
          case "not_found": {
            throw new TRPCError({ code: "NOT_FOUND", message: outcome.error });
          }
          case "conflict": {
            throw new TRPCError({ code: "CONFLICT", message: outcome.error });
          }
        }
      }),
  }),
});

export type AdminRouter = typeof adminRouter;
