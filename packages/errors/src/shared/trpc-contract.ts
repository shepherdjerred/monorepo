import type { ErrorsRouter } from "#server/trpc-router.ts";

/**
 * The tRPC router's type, for the browser and for typed callers such as
 * `toolkit errors` (`createConsoleClient<AppRouter>`). A type-only import: no
 * server code crosses into the client bundle.
 */
export type AppRouter = ErrorsRouter & { readonly __wireContract?: never };
