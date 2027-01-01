import { createTRPCClient, routerType, httpLink } from "@trpc/client";
import type { inferRouterOutputs } from "@trpc/server";
import { createTRPCContext } from "@trpc/tanstack-react-query";
import type { AccountRouter } from "#account/server/rpc.ts";

type Outputs = inferRouterOutputs<AccountRouter>;
export type Session = NonNullable<Outputs["session"]>;
export type Settings = Outputs["settings"];
export type SaveResult = Outputs["saveSettings"][number];

export const trpcClient = createTRPCClient({
  router: routerType<AccountRouter>(),
  links: [httpLink({ url: "/api/trpc" })],
});

export const { TRPCProvider, useTRPC } = createTRPCContext<AccountRouter>();
