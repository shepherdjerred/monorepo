import { createTRPCClient, routerType, httpLink } from "@trpc/client";
import type { inferRouterOutputs } from "@trpc/server";
import { createTRPCContext } from "@trpc/tanstack-react-query";
import type { ForumAccountRouter } from "#account/server/rpc.ts";

// The forum's procedures exist only while its flag is on. The pages call them
// only after the server itself led there.
type Outputs = inferRouterOutputs<ForumAccountRouter>;
export type Session = NonNullable<Outputs["session"]>;
export type Overview = Outputs["connections"]["list"];
export type PendingChange = NonNullable<Outputs["connections"]["pending"]>;
export type ForumRemoval = NonNullable<Outputs["forum"]["removal"]>;
export type Settings = Outputs["settings"];
export type SaveResult = Outputs["saveSettings"][number];

export const trpcClient = createTRPCClient({
  router: routerType<ForumAccountRouter>(),
  links: [httpLink({ url: "/api/trpc" })],
});

export const { TRPCProvider, useTRPC } =
  createTRPCContext<ForumAccountRouter>();
