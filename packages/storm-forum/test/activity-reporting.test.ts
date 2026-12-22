import type { ErrorEvent } from "@sentry/bun";
import { ApplicationFailure } from "@temporalio/activity";
import { expect, test, vi } from "vitest";
import {
  extractForumExitCode,
  reportForumActivity,
  sanitizeForumError,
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

test("extracts exit codes from direct, wrapped, and aggregated forum errors", () => {
  const phpError = new PhpOperationError("cmd.php", 255, 42);
  expect(extractForumExitCode(phpError)).toBe("255");
  expect(
    extractForumExitCode(
      new AggregateError(
        [new Error("status cache failed"), phpError],
        "Forum housekeeping failed",
      ),
    ),
  ).toBe("255");
  expect(
    extractForumExitCode(
      new Error("Forum error import failed; will retry", { cause: phpError }),
    ),
  ).toBe("255");
  expect(extractForumExitCode(new Error("no exit code"))).toBeUndefined();
});

test("preserves safe activity and exitCode tags while redacting sensitive forum error details", () => {
  const phpError = new PhpOperationError("cmd.php", 1, 128);
  const event: ErrorEvent = {
    type: undefined,
    user: { email: "admin@example.com" },
    extra: { dsn: "mysql://secret" },
    tags: { activity: "maintainStormForum", dsn: "drop-me" },
    exception: {
      values: [{ type: "PhpOperationError", value: "secret stderr" }],
    },
  };

  const sanitized = sanitizeForumError(event, {
    originalException: new AggregateError(
      [phpError],
      "Forum housekeeping failed",
    ),
  });
  expect(sanitized.tags).toEqual({
    activity: "maintainStormForum",
    exitCode: "1",
  });
  expect(sanitized.user).toBeUndefined();
  expect(sanitized.extra).toBeUndefined();
  expect(sanitized.exception?.values?.[0]?.value).toBe(
    "Forum activity error (details redacted)",
  );

  const untrusted: ErrorEvent = {
    type: undefined,
    tags: { activity: "unknownActivity", exitCode: "not-a-code" },
    exception: { values: [{ type: "Error", value: "boom" }] },
  };
  expect(sanitizeForumError(untrusted).tags).toBeUndefined();
});
