import type { AppRouter } from "@shepherdjerred/finance/server/router.ts";
import { Loaded } from "@shepherdjerred/loaded";
import {
  createTRPCClient,
  httpBatchLink,
  routerType,
  TRPCClientError,
} from "@trpc/client";
import { createTRPCContext } from "@trpc/tanstack-react-query";

type FinanceTrpcContext = ReturnType<typeof createTRPCContext<AppRouter>>;

const trpcContext: FinanceTrpcContext = createTRPCContext<AppRouter>();

export const TRPCProvider: FinanceTrpcContext["TRPCProvider"] =
  trpcContext.TRPCProvider;
export const useTRPCClient: FinanceTrpcContext["useTRPCClient"] =
  trpcContext.useTRPCClient;
export const useTRPC: FinanceTrpcContext["useTRPC"] = trpcContext.useTRPC;

export const trpcClient = createTRPCClient({
  router: routerType<AppRouter>(),
  links: [
    httpBatchLink({
      url: "/trpc",
    }),
  ],
});

/**
 * What went wrong, in plain words. Browsers report a request that never got an
 * answer as a TypeError, each with its own wording.
 */
export function problemOf(error: unknown): string {
  return error instanceof TRPCClientError && error.cause instanceof TypeError
    ? "Finance did not answer. Check your connection, then try again."
    : Loaded.messageOf(error);
}
