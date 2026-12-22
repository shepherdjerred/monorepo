import type { AppRouter as ServerAppRouter } from "#server/trpc.ts";

/**
 * Type-only wire contract of the tRPC router, shared by the CLI client,
 * service clients, and Hub UI without pulling server or Chromium runtime code
 * into client bundles.
 */
export type AppRouter = ServerAppRouter & { readonly __wireContract?: never };
