import type { IrisAppRouter } from "@shepherdjerred/iris-daemon/router";
import { QueryClient } from "@tanstack/react-query";
import { createTRPCClient, routerType, httpBatchLink } from "@trpc/client";
import { createTRPCContext } from "@trpc/tanstack-react-query";

export const { TRPCProvider, useTRPC, useTRPCClient } =
  createTRPCContext<IrisAppRouter>();

export function createIrisTRPCClient() {
  return createTRPCClient({
    router: routerType<IrisAppRouter>(),
    links: [httpBatchLink({ url: "/trpc" })],
  });
}

export function createIrisQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        refetchOnWindowFocus: true,
        staleTime: 10_000,
      },
    },
  });
}
