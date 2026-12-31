import type { Context } from "hono";
import { matchedRoutes } from "hono/route";

export type RequestCount = {
  readonly method: string;
  readonly route: string;
  readonly status: string;
  readonly value: number;
};

export type TrpcProcedureType = "query" | "mutation" | "subscription";
export type TrpcProcedureResult = "ok" | "error";

export type TrpcProcedureCount = {
  readonly procedure: string;
  readonly type: TrpcProcedureType;
  readonly result: TrpcProcedureResult;
  readonly value: number;
};

const TRPC_PREFIX = "/trpc/";
const KNOWN_HTTP_METHODS: ReadonlySet<string> = new Set([
  "CONNECT",
  "DELETE",
  "GET",
  "HEAD",
  "OPTIONS",
  "PATCH",
  "POST",
  "PUT",
  "TRACE",
]);

/**
 * What a request asked for, as a bounded label: the REST route pattern that
 * answered it (`/api/v1/deployments/:id/approval`, even when it was refused),
 * each known tRPC procedure in a batch (`/trpc/deployment.approve`), `spa`
 * or a static file pattern, or `unmatched`. Never a path with identifiers.
 */
export function requestRoutes(
  c: Context,
  procedures: ReadonlySet<string>,
): string[] {
  if (c.req.path.startsWith(TRPC_PREFIX)) {
    const known = c.req.path
      .slice(TRPC_PREFIX.length)
      .split(",")
      .filter((name) => procedures.has(name));
    return known.length === 0
      ? ["unmatched"]
      : known.map((name) => `${TRPC_PREFIX}${name}`);
  }
  const routes = matchedRoutes(c);
  // Middleware is registered for every method; the route that serves the
  // request is the first one bound to its method. A refusal in middleware
  // (authentication, the write pause) still names it.
  const served = routes.find(
    (route) =>
      route.method !== "ALL" && route.path !== "*" && route.path !== "/*",
  );
  if (served !== undefined) return [served.path];
  const answered = routes[c.req.routeIndex]?.path;
  if (answered === "*") return ["spa"];
  return answered === undefined || answered === "/*" || answered === "/api/*"
    ? ["unmatched"]
    : [answered];
}

/**
 * Requests served since the process started, by method, route and status.
 * The per-route count is the serve-both rule's evidence: a REST route is
 * deleted only once its count stayed at zero across a release of every
 * caller.
 */
export function createRequestCounts() {
  const counts = new Map<string, RequestCount>();
  return {
    record(method: string, route: string, status: number) {
      const methodLabel = KNOWN_HTTP_METHODS.has(method) ? method : "_OTHER";
      const key = `${methodLabel} ${route} ${String(status)}`;
      const previous = counts.get(key);
      counts.set(key, {
        method: methodLabel,
        route,
        status: String(status),
        value: (previous?.value ?? 0) + 1,
      });
    },
    snapshot(): RequestCount[] {
      return [...counts.values()];
    },
  };
}

/**
 * Bounded per-procedure tRPC invocation counts since start, labeled by
 * registered procedure path, procedure type (`query`/`mutation`/`subscription`),
 * and outcome (`ok`/`error`). Only matched procedures invoke tRPC middleware,
 * so the `procedure` label is bounded to the router's static procedure set.
 */
export function createTrpcProcedureCounts() {
  const counts = new Map<string, TrpcProcedureCount>();
  return {
    record(
      procedure: string,
      type: TrpcProcedureType,
      result: TrpcProcedureResult,
    ) {
      const key = `${procedure} ${type} ${result}`;
      const previous = counts.get(key);
      counts.set(key, {
        procedure,
        type,
        result,
        value: (previous?.value ?? 0) + 1,
      });
    },
    snapshot(): TrpcProcedureCount[] {
      return [...counts.values()];
    },
  };
}
