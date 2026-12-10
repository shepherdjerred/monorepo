import type { DeliveryRouter } from "#server/browser/router.ts";

/**
 * The browser API's type, for the client. A type-only import: no server code
 * crosses into the bundle.
 */
export type AppRouter = DeliveryRouter & { readonly __wireContract?: never };
