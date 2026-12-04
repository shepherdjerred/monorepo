import type { AdminRouter } from "@shepherdjerred/mail/server/admin-router.ts";
import type { ApiRouter } from "@shepherdjerred/mail/server/api-router.ts";

/**
 * The operator console's tRPC router (`:7370/trpc`), for the browser. A
 * type-only import: no server code crosses into the client bundle.
 */
export type AppRouter = AdminRouter & { readonly __wireContract?: never };

/**
 * The submission API's tRPC router (`:7371/trpc`), for
 * `@shepherdjerred/mail/sender`.
 */
export type MailApiRouter = ApiRouter & { readonly __wireContract?: never };
