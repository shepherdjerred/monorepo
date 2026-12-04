import type { FlagsRouter } from "./trpc-router.ts";

/**
 * The management API's type, for the browser and typed callers (toolkit,
 * Temporal). A type-only import: no server code crosses into a caller.
 */
export type AppRouter = FlagsRouter & { readonly __wireContract?: never };
