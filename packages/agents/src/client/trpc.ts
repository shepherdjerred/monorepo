import { createTRPCContext } from "@trpc/tanstack-react-query";
import type { AppRouter } from "@shepherdjerred/agents/router.ts";

export const { TRPCProvider, useTRPC } = createTRPCContext<AppRouter>();
