import type { AppRouter } from "@shepherdjerred/finance/server/router.ts";
import { createTRPCClient, routerType, httpBatchLink } from "@trpc/client";
import { createTRPCContext } from "@trpc/tanstack-react-query";

type FinanceTrpcContext = ReturnType<typeof createTRPCContext<AppRouter>>;

const trpcContext: FinanceTrpcContext = createTRPCContext<AppRouter>();

export const TRPCProvider: FinanceTrpcContext["TRPCProvider"] =
  trpcContext.TRPCProvider;
export const useTRPC: FinanceTrpcContext["useTRPC"] = trpcContext.useTRPC;

export const trpcClient = createTRPCClient({
  router: routerType<AppRouter>(),
  links: [
    httpBatchLink({
      url: "/trpc",
    }),
  ],
});
