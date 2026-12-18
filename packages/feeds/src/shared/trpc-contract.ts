import type { FeedsRouter } from "@shepherdjerred/feeds/server/trpc-router.ts";

/**
 * The Feeds tRPC router's type, for the browser and first-party callers
 * (`createConsoleClient<AppRouter>` / `createTRPCClient<AppRouter>`). A
 * type-only import so no server code crosses into the client bundle or
 * Temporal worker runtime.
 */
export type AppRouter = FeedsRouter & { readonly __wireContract?: never };
