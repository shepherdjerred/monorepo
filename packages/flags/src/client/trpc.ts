import type { inferRouterOutputs } from "@trpc/server";
import {
  createConsoleTRPCClient,
  createConsoleTRPCReact,
} from "@shepherdjerred/console-client";
import type { AppRouter } from "@shepherdjerred/flags/trpc-contract.ts";

export const { TRPCProvider, useTRPC, useTRPCClient } =
  createConsoleTRPCReact<AppRouter>();

/** The page's tRPC client: `/trpc` on the same origin, queries batched. */
export function createFlagsTRPCClient() {
  return createConsoleTRPCClient<AppRouter>();
}

export type FlagsTRPCClient = ReturnType<typeof createFlagsTRPCClient>;

/** What each procedure returns, as the browser receives it. */
type FlagsOutputs = inferRouterOutputs<AppRouter>;
export type FlagsHistoryPage = FlagsOutputs["flags"]["history"];
export type FlagsMetadata = FlagsOutputs["deployments"]["metadata"];
export type FlagsArchive = FlagsOutputs["archive"];
export type FlagsDrift = FlagsOutputs["diff"];
export type FlagsUsage = FlagsOutputs["usage"];
export type FlagsExceptions = FlagsOutputs["exceptions"];
export type FlagsMentions = FlagsOutputs["flags"]["mentions"];
