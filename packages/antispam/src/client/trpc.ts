import { createConsoleTRPCReact } from "@shepherdjerred/console-client";
import type { AppRouter } from "@shepherdjerred/antispam/router.ts";

export const { TRPCProvider, useTRPC } = createConsoleTRPCReact<AppRouter>();
