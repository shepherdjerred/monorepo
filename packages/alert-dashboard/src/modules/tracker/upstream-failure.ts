import { TRPCError } from "@trpc/server";

/** Tracker may have created the issue without answering, so say to look. */
const UNANSWERED_CREATE_MESSAGE =
  "Tracker did not answer in time. Look for the issue in Tracker before you try again.";

/** A request to Tracker that got no response. */
export function upstreamFailure(
  procedure: string,
  timedOut: boolean,
  cause: unknown,
): TRPCError {
  return new TRPCError({
    code: "SERVICE_UNAVAILABLE",
    message:
      timedOut && procedure === "issues.create"
        ? UNANSWERED_CREATE_MESSAGE
        : "Tracker is unreachable.",
    cause,
  });
}
