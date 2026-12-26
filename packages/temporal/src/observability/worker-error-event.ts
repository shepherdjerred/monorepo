import type { ErrorEvent, EventHint } from "@sentry/bun";
import { isGrpcServiceError, ServiceError } from "@temporalio/client";
import { prepareServerError } from "@shepherdjerred/bugsink-config/server";
import { currentActivityTags } from "./activity-errors.ts";

/** Temporal's client hides the gRPC status in the cause, as a number. */
function grpcCodeOf(error: unknown): number | undefined {
  return error instanceof ServiceError && isGrpcServiceError(error.cause)
    ? error.cause.code
    : undefined;
}

/**
 * Add what only a Temporal worker knows, then apply the shared policy: details
 * are kept and credentials removed. The sender's own tags win.
 */
export function prepareWorkerError(
  event: ErrorEvent,
  hint?: EventHint,
): ErrorEvent {
  const grpcCode = grpcCodeOf(hint?.originalException);
  event.tags = {
    ...currentActivityTags(),
    ...(grpcCode === undefined ? {} : { grpcCode: String(grpcCode) }),
    ...event.tags,
  };
  return prepareServerError(event, hint);
}
