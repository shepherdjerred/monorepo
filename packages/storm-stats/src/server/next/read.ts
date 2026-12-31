import type { Database } from "bun:sqlite";
import type { ViewerRole } from "@shepherdjerred/storm-stats/shared/contract.ts";

export type NextReadRequest = {
  readonly db: Database;
  readonly now: Date;
  /** The address's parameters, decoded. */
  readonly params: Readonly<Record<string, string>>;
  readonly query: URLSearchParams;
  readonly viewer: ViewerRole;
};

export type NextReadResult =
  | { readonly status: 200; readonly body: object }
  | { readonly status: 400 | 404; readonly error: string };

/** One read endpoint of the redesigned site. */
export type NextRead = {
  /** Hono's form: `/api/v1/towns/:name`. */
  readonly path: `/api/v1/${string}`;
  readonly read: (request: NextReadRequest) => NextReadResult;
  /** Set for an answer that must never be reused from the cache. */
  readonly live?: true;
};
