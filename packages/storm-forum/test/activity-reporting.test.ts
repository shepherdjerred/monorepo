import type { ErrorEvent } from "@sentry/bun";
import { ApplicationFailure } from "@temporalio/activity";
import { expect, test, vi } from "vitest";
import {
  createForumErrorOptions,
  reportForumActivity,
} from "#src/activity-reporting.ts";
import { PhpOperationError } from "#src/process.ts";

test("reports unexpected failures and preserves the same failure for Temporal", async () => {
  const error = new Error("failed");
  const report = vi.fn();
  await expect(
    reportForumActivity(() => Promise.reject(error), report),
  ).rejects.toBe(error);
  expect(report).toHaveBeenCalledExactlyOnceWith(error);
});

test("does not report expected non-retryable input failures", async () => {
  const error = ApplicationFailure.nonRetryable("invalid input");
  const report = vi.fn();
  await expect(
    reportForumActivity(() => Promise.reject(error), report),
  ).rejects.toBe(error);
  expect(report).not.toHaveBeenCalled();
});

test("reports a failed PHP command with its activity, message and exit code", () => {
  const phpError = new PhpOperationError("cmd.php", 255, 42);
  const event: ErrorEvent = {
    type: undefined,
    tags: { activity: "maintainStormForum" },
    exception: { values: [{ type: "Error", value: "Housekeeping failed" }] },
  };
  expect(
    createForumErrorOptions("test").beforeSend?.(event, {
      originalException: new AggregateError(
        [new Error("status cache failed"), phpError],
        "Housekeeping failed",
      ),
    }),
  ).toMatchObject({
    tags: { activity: "maintainStormForum", exitCode: "255" },
    exception: { values: [{ value: "Housekeeping failed" }] },
  });
});
