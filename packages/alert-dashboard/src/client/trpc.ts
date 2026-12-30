import { createConsoleTRPCReact } from "@shepherdjerred/console-client";
import {
  createTRPCClient,
  routerType,
  httpBatchLink,
  httpLink,
  httpSubscriptionLink,
  splitLink,
} from "@trpc/client";

import type { AppRouter } from "#shared/trpc-contract";

const UNBATCHED_PROCEDURES = new Set(["ops.review"]);

function isSlowIsolatedProcedure(path: string): boolean {
  return UNBATCHED_PROCEDURES.has(path) || path.startsWith("investigate.");
}

export const trpcClient = createTRPCClient({
  router: routerType<AppRouter>(),
  links: [
    splitLink({
      condition: (operation) => operation.type === "subscription",
      true: httpSubscriptionLink({ url: "/trpc" }),
      false: splitLink({
        condition: (operation) => isSlowIsolatedProcedure(operation.path),
        true: httpLink({ url: "/trpc" }),
        false: httpBatchLink({ url: "/trpc" }),
      }),
    }),
  ],
});

export const { TRPCProvider, useTRPC, useTRPCClient } =
  createConsoleTRPCReact<AppRouter>();
