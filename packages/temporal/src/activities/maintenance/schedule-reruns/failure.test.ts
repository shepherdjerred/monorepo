import {
  ActivityFailure,
  ApplicationFailure,
  CancelledFailure,
  RetryState,
  TerminatedFailure,
  TimeoutFailure,
  TimeoutType,
} from "@temporalio/common";
import { expect, test } from "vitest";
import { classifyRunFailure } from "./core.ts";

function activityFailure(
  cause: Error,
  retryState: RetryState = RetryState.MAXIMUM_ATTEMPTS_REACHED,
) {
  return new ActivityFailure(
    "Activity task failed",
    "fetchManifest",
    "1",
    retryState,
    undefined,
    cause,
  );
}

function recorded(type: string, message: string, cause?: Error) {
  return ApplicationFailure.create({
    type,
    message,
    ...(cause === undefined ? {} : { cause }),
  });
}

const timeout = new TimeoutFailure(
  "timed out",
  undefined,
  TimeoutType.START_TO_CLOSE,
);

test.each([
  ["a Workflow execution timeout", timeout],
  ["an Activity timeout", activityFailure(timeout)],
  [
    "a request that timed out",
    activityFailure(recorded("TimeoutError", "The operation timed out.")),
  ],
  [
    "a refused connection",
    activityFailure(
      recorded("TypeError", "ECONNREFUSED: Unable to connect. Is the computer"),
    ),
  ],
  [
    "an Activity lost to a worker redeploy",
    activityFailure(
      recorded(
        "WorkerShutdown",
        "Worker is shutting down and this activity did not complete in time",
      ),
    ),
  ],
  [
    "a timeout under a wrapper",
    activityFailure(
      recorded("Error", "probe failed", recorded("TimeoutError", "timed out")),
    ),
  ],
])("%s is transient", (_name, failure) => {
  expect(classifyRunFailure(failure)).toBe("transient");
});

test.each([
  ["an HTTP status", recorded("Error", "failed with HTTP 503")],
  ["a coding mistake", recorded("TypeError", "x is not a function")],
  ["a quota message", recorded("Error", "quota exceeded")],
  ["a mention of an errno", recorded("Error", "saw ECONNRESET: earlier")],
  ["a contract break", recorded("ZodError", "invalid input")],
])("%s is not known to be transient", (_name, cause) => {
  expect(classifyRunFailure(activityFailure(cause))).toBe("not_transient");
});

test("a missing failure is not known to be transient", () => {
  expect(classifyRunFailure(undefined)).toBe("not_transient");
});

test("a non-retryable failure wins over a transient cause", () => {
  const failure = ApplicationFailure.create({
    type: "AnalyticsAuthError",
    message: "HTTP 401",
    nonRetryable: true,
    cause: timeout,
  });
  expect(classifyRunFailure(activityFailure(failure))).toBe("non_retryable");
});

test("a type the retry policy lists as non-retryable is non-retryable", () => {
  expect(
    classifyRunFailure(
      activityFailure(
        recorded("TimeoutError", "timed out"),
        RetryState.NON_RETRYABLE_FAILURE,
      ),
    ),
  ).toBe("non_retryable");
});

test.each([
  new CancelledFailure("cancelled", [], timeout),
  activityFailure(new CancelledFailure("cancelled")),
  new TerminatedFailure("terminated"),
])("an operator's stop is never transient", (failure) => {
  expect(classifyRunFailure(failure)).toBe("operator_stopped");
});
