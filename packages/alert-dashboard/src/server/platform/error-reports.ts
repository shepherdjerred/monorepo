import {
  reportServerError,
  type ErrorContext,
} from "@shepherdjerred/bugsink-config/server";
import { IdentityRejectedError } from "@shepherdjerred/console-server";
import type { Context } from "hono";
import { routePath } from "hono/route";

/**
 * The reason an operator check failed, for the `cause` of the error a route
 * throws. The check reports its own outages, so the route's report is skipped.
 */
export function operatorRefusal(failure: {
  readonly status: 401 | 403 | 503;
  readonly error: string;
}): IdentityRejectedError {
  return new IdentityRejectedError(failure.status, failure.error, {
    reported: true,
  });
}

function alreadyReported(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    if (current instanceof IdentityRejectedError) return current.reported;
    current = current.cause;
  }
  return false;
}

/**
 * Report a request Hub answers with a 5xx, where the cause is still known. A
 * client that went away cancels its upstream call; that is not a failure.
 */
export function reportRequestFailure(
  context: Context,
  error: unknown,
  facts: ErrorContext = {},
): void {
  if (context.req.raw.signal.aborted || alreadyReported(error)) return;
  reportServerError(error, {
    service: "hub",
    method: context.req.method,
    route: routePath(context),
    requestId: context.res.headers.get("x-request-id") ?? undefined,
    ...facts,
  });
}
