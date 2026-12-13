import { ApplicationFailure } from "@temporalio/activity";
import { expect, test, vi } from "vitest";
import { reportForumActivity } from "#src/activity-reporting.ts";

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
