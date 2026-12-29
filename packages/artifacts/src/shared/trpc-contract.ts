import type { AppRouter as ServerRouter } from "#server/router.ts";

/**
 * The tRPC router type; `maintenance.*` is served on the internal host only.
 * A type-only import: no server code crosses into a client bundle.
 */
export type AppRouter = ServerRouter & { readonly __wireContract?: never };
