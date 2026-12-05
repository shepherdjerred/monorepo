import type { AnalyticsRouter } from "#server/router.ts";

/**
 * The tRPC router's type, for the browser and for typed callers.
 * A type-only import: no server code crosses into the client bundle.
 */
export type AppRouter = AnalyticsRouter & { readonly __wireContract?: never };
