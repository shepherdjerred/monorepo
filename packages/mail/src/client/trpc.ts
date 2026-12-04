import {
  createConsoleTRPCClient,
  createConsoleTRPCReact,
} from "@shepherdjerred/console-client";
import type { AppRouter } from "@shepherdjerred/mail/shared/trpc-contract.ts";

export const { TRPCProvider, useTRPC } = createConsoleTRPCReact<AppRouter>();

export function createMailTRPCClient() {
  return createConsoleTRPCClient<AppRouter>();
}
