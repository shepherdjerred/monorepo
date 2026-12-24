import type {
  HnAppRouter,
  HnInternalRouter,
} from "@shepherdjerred/orange/server/trpc/router.ts";

/**
 * The public tRPC router contract (`:7450/trpc`), for the browser SPA.
 * Type-only import so server implementation never enters the client bundle.
 */
export type AppRouter = HnAppRouter & { readonly __wireContract?: never };

/**
 * The internal tRPC router contract (`:7451/internal/trpc`), for Temporal
 * workers and cluster automation.
 */
export type InternalAppRouter = HnInternalRouter & {
  readonly __wireContract?: never;
};
