import {
  createConsoleTRPC,
  type ConsoleTRPCContext,
} from "@shepherdjerred/console-server";
import {
  AdminCancelInputSchema,
  AdminCancelResponseSchema,
  AdminMessageDetailSchema,
  AdminMessagesInputSchema,
  AdminMessagesResponseSchema,
  AdminOverviewResponseSchema,
  AdminRetentionInputSchema,
  AdminRetentionResponseSchema,
  AdminRetryResponseSchema,
  MessageIdInputSchema,
} from "@shepherdjerred/mail/shared/contract.ts";
import { TRPCError } from "@trpc/server";
import {
  cancelAdminMessage,
  listFilter,
  readAdminOverview,
  retryAdminMessage,
  runAdminRetention,
  type AdminDependencies,
} from "./admin-operations.ts";

export type AdminContext = ConsoleTRPCContext & {
  readonly admin: AdminDependencies;
};

const { router, publicProcedure } = createConsoleTRPC<AdminContext>();

type AdminMutationOutcome<TResponse> =
  | { readonly kind: "ok"; readonly response: TResponse }
  | { readonly kind: "not_found"; readonly error: string }
  | { readonly kind: "conflict"; readonly error: string };

function unwrapMutationOutcome<TResponse>(
  outcome: AdminMutationOutcome<TResponse>,
): TResponse {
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
}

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
      .mutation(async ({ ctx, input }) =>
        unwrapMutationOutcome(await retryAdminMessage(ctx.admin, input.id)),
      ),
    cancel: publicProcedure
      .input(AdminCancelInputSchema)
      .output(AdminCancelResponseSchema)
      .mutation(async ({ ctx, input }) =>
        unwrapMutationOutcome(
          await cancelAdminMessage(ctx.admin, input.id, input.reason),
        ),
      ),
  }),
  retention: router({
    run: publicProcedure
      .input(AdminRetentionInputSchema)
      .output(AdminRetentionResponseSchema)
      .mutation(async ({ ctx, input }) => runAdminRetention(ctx.admin, input)),
  }),
});

export type AdminRouter = typeof adminRouter;
