import { createTRPCContext } from "@trpc/tanstack-react-query";
import type { AppRouter } from "@shepherdjerred/test-engine/router.ts";

export const { TRPCProvider, useTRPC } = createTRPCContext<AppRouter>();
