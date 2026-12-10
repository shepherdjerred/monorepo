import type { ExperimentsRouter } from "./trpc-router.ts";

/**
 * The tRPC router's type, for the browser (`browser/client.ts`) and typed
 * callers (toolkit). A type-only import: no server code crosses into a client
 * bundle.
 */
export type AppRouter = ExperimentsRouter & { readonly __wireContract?: never };
