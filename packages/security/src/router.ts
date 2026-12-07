/**
 * `@shepherdjerred/security/router`: the tRPC router type for typed clients
 * (`toolkit security`, Hub's security pages). Type-only; importing it pulls
 * in no server code at runtime.
 */
import type { SecurityRouter as ServerRouter } from "#server/router.ts";

export type SecurityRouter = ServerRouter & {
  readonly __wireContract?: never;
};
