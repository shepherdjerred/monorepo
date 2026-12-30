import { QueryClient } from "@tanstack/react-query";
import { createTRPCClient, routerType, httpBatchLink } from "@trpc/client";
import { createTRPCContext } from "@trpc/tanstack-react-query";
import type { AppRouter } from "@shepherdjerred/orange/shared/trpc-contract.ts";

type HnTrpcContext = ReturnType<typeof createTRPCContext<AppRouter>>;

const trpcContext: HnTrpcContext = createTRPCContext<AppRouter>();

export const TRPCProvider: HnTrpcContext["TRPCProvider"] =
  trpcContext.TRPCProvider;
export const useTRPC: HnTrpcContext["useTRPC"] = trpcContext.useTRPC;

export function createHnTrpcClient(baseUrl = "/trpc") {
  return createTRPCClient({
    router: routerType<AppRouter>(),
    links: [
      httpBatchLink({
        url: baseUrl,
        fetch: (input, init) => {
          const requestInit: RequestInit = {
            credentials: "same-origin",
            ...(init?.method === undefined ? {} : { method: init.method }),
            ...(init?.headers === undefined ? {} : { headers: init.headers }),
            ...(init?.body === undefined ? {} : { body: init.body }),
            ...(init?.signal === undefined ? {} : { signal: init.signal }),
          };
          return fetch(input, requestInit);
        },
      }),
    ],
  });
}

export type HnTrpcClient = ReturnType<typeof createHnTrpcClient>;

export function createHnQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 25_000,
        gcTime: 5 * 60_000,
        retry: 1,
        refetchOnWindowFocus: false,
      },
      mutations: {
        retry: 0,
      },
    },
  });
}
