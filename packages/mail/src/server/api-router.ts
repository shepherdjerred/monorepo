import {
  createConsoleTRPC,
  IdentityRejectedError,
  type ConsoleTRPCContext,
  type IdentityScheme,
} from "@shepherdjerred/console-server";
import {
  MessageIdInputSchema,
  MessageReceiptResponseSchema,
  SendMessageRequestSchema,
  SendMessageResponseSchema,
} from "@shepherdjerred/mail/shared/contract.ts";
import { TRPCError } from "@trpc/server";
import {
  authenticateBearerClient,
  type AuthenticatedMailClient,
  type MailClientsMap,
} from "./auth.ts";
import { submitMessage, type SendDependencies } from "./send-operations.ts";

/** The scope every caller token carries on the submission API. */
export const MAIL_SEND_SCOPE = "send";
/**
 * The submission API's caller: the same per-client bearer tokens and
 * constant-time comparison as `POST /v1/messages`. A request with no
 * `Authorization` header is anonymous; a token that matches no client is 401.
 */
export function mailClientIdentity(clients: MailClientsMap): IdentityScheme {
  return ({ request }) => {
    const header = request.headers.get("authorization");
    if (header === null) return Promise.resolve(undefined);
    const client = authenticateBearerClient(header, clients);
    return client === null
      ? Promise.reject(new IdentityRejectedError(401, "Unauthorized"))
      : Promise.resolve({
          kind: "machine",
          id: client.clientId,
          scopes: [MAIL_SEND_SCOPE],
        });
  };
}

export type ApiContext = ConsoleTRPCContext & {
  readonly api: SendDependencies;
};

const { router, machineProcedure } = createConsoleTRPC<ApiContext>();

const callerProcedure = machineProcedure(MAIL_SEND_SCOPE);

function callerOf(api: SendDependencies, id: string): AuthenticatedMailClient {
  const config = api.clients[id];
  if (config === undefined) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Unauthorized" });
  }
  return { clientId: id, config };
}

const REFUSAL_CODES = {
  400: "BAD_REQUEST",
  403: "FORBIDDEN",
  429: "TOO_MANY_REQUESTS",
} as const;

/**
 * The in-cluster submission API on `:7371`, beside `POST /v1/messages` and
 * `GET /v1/messages/:id`. `@shepherdjerred/mail/sender` is its typed client.
 */
export const apiRouter = router({
  messages: router({
    send: callerProcedure
      .input(SendMessageRequestSchema)
      .output(SendMessageResponseSchema)
      .mutation(async ({ ctx, input }) => {
        const caller = callerOf(ctx.api, ctx.machine.id);
        ctx.api.metrics?.apiRequestsTotal.inc({
          surface: "trpc",
          operation: "send",
          client_id: caller.clientId,
        });
        const outcome = await submitMessage(ctx.api, caller, input);
        if (outcome.kind === "refused") {
          throw new TRPCError({
            code: REFUSAL_CODES[outcome.status],
            message: outcome.error,
          });
        }
        return outcome.response;
      }),
    receipt: callerProcedure
      .input(MessageIdInputSchema)
      .output(MessageReceiptResponseSchema)
      .query(async ({ ctx, input }) => {
        const caller = callerOf(ctx.api, ctx.machine.id);
        ctx.api.metrics?.apiRequestsTotal.inc({
          surface: "trpc",
          operation: "receipt",
          client_id: caller.clientId,
        });
        const receipt = await ctx.api.store.getReceipt(
          caller.clientId,
          input.id,
        );
        if (receipt === null) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Message not found",
          });
        }
        return receipt;
      }),
  }),
});

export type ApiRouter = typeof apiRouter;
