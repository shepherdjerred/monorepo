import { createTRPCClient, routerType, httpLink } from "@trpc/client";
import type { inferRouterOutputs } from "@trpc/server";
import { createTRPCContext } from "@trpc/tanstack-react-query";
import type { ConnectedAccountRouter } from "#account/server/rpc.ts";

type Outputs = inferRouterOutputs<ConnectedAccountRouter>;
export type Session = NonNullable<Outputs["session"]>;
export type Overview = Outputs["connections"]["list"];
export type PendingChange = NonNullable<Outputs["connections"]["pending"]>;
export type Settings = Outputs["settings"];
export type SaveResult = Outputs["saveSettings"][number];

export const trpcClient = createTRPCClient({
  router: routerType<ConnectedAccountRouter>(),
  links: [httpLink({ url: "/api/trpc" })],
});

export const { TRPCProvider, useTRPC } =
  createTRPCContext<ConnectedAccountRouter>();
