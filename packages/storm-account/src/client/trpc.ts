import { createTRPCClient, httpLink } from "@trpc/client";
import { createTRPCContext } from "@trpc/tanstack-react-query";
import type { AccountRouter } from "#account/server/rpc.ts";

export const trpcClient = createTRPCClient<AccountRouter>({
  links: [httpLink({ url: "/api/trpc" })],
});

export const { TRPCProvider, useTRPC } = createTRPCContext<AccountRouter>();
