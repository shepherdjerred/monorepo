import { QueryClient } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, routerType } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { uiStore } from "#client/app/ui-store.ts";
import type { AppRouter } from "#server/router.ts";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 2000,
      retry: 1,
    },
  },
});

export const trpcClient = createTRPCClient({
  router: routerType<AppRouter>(),
  links: [
    httpBatchLink({
      url: "/trpc",
      headers: () => {
        const seat = uiStore.getSnapshot().context.hotseatSeatIndex;
        if (seat === null) {
          return {};
        }
        return {
          "x-scythe-seat": String(seat),
        };
      },
    }),
  ],
});

export const trpc = createTRPCOptionsProxy<AppRouter>({
  client: trpcClient,
  queryClient,
});
