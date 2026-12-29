import { createConsoleTRPCReact } from "@shepherdjerred/console-client";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@shepherdjerred/artifacts/trpc-contract";

/** The tRPC bindings for TanStack Query: `useTRPC().boards.get.queryOptions(…)`. */
export const { TRPCProvider, useTRPC, useTRPCClient } =
  createConsoleTRPCReact<AppRouter>();

type Output = inferRouterOutputs<AppRouter>;
export type InboxBoard = Output["inbox"]["list"]["boards"][number];
export type BoardData = Output["boards"]["get"];
export type ArtifactDetail = Output["artifacts"]["get"];
