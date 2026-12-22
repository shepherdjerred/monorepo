import {
  ServiceError,
  isGrpcCancelledError,
  isGrpcServiceError,
  isGrpcDeadlineError,
} from "@temporalio/client";

/**
 * Whether a long-poll ended because its own bounded window elapsed.
 *
 * The client propagates the deadline to the Temporal server, which resets the
 * stream when it expires. If that reset reaches grpc-js before the client's
 * own deadline timer runs (a busy event loop delays the timer), the same expiry
 * surfaces as CANCELLED rather than DEADLINE_EXCEEDED. A CANCELLED call counts
 * as expiry only once the window has passed; earlier it is a real failure.
 */
export function boundedPollExpired(
  error: unknown,
  pollDeadline: number,
  now: number,
): boolean {
  return (
    error instanceof ServiceError &&
    isGrpcServiceError(error.cause) &&
    (isGrpcDeadlineError(error.cause) ||
      (isGrpcCancelledError(error.cause) && now >= pollDeadline))
  );
}
