import { createConsoleTRPCReact } from "@shepherdjerred/console-client";
import type { AppRouter } from "@shepherdjerred/support/router";

export const { TRPCProvider, useTRPC, useTRPCClient } =
  createConsoleTRPCReact<AppRouter>();
