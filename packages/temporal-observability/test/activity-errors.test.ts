import { describe, expect, it, vi } from "vitest";
import { ApplicationFailure, CancelledFailure } from "@temporalio/activity";
import {
  currentActivityTags,
  markActivityReported,
  reportActivityFailure,
  withoutActivityTags,
} from "@shepherdjerred/temporal-observability/activity-errors";

describe("shared temporal activity error reporter", () => {
  it("reports exhausted attempts with workflow and activity tags and scopes currentActivityTags", async () => {
    const report = vi.fn();
    const error = Object.assign(new Error("database connection reset"), {
      code: "ECONNRESET",
    });

    await expect(
      reportActivityFailure(
        {
          activityType: "syncMatchHistory",
          attempt: 3,
          maximumAttempts: 3,
          temporalNamespace: "prod",
          workflowType: "matchIngestWorkflow",
          workflowId: "wf-123",
          runId: "run-456",
          taskQueue: "scout-prod-background",
        },
        report,
        async () => {
          expect(currentActivityTags()).toEqual({
            operation: "syncMatchHistory",
            activityType: "syncMatchHistory",
            attempt: 3,
            temporalNamespace: "prod",
            workflowType: "matchIngestWorkflow",
            workflowId: "wf-123",
            runId: "run-456",
            taskQueue: "scout-prod-background",
          });
          let innerTags: unknown;
          withoutActivityTags(() => {
            innerTags = currentActivityTags();
          });
          expect(innerTags).toEqual({});
          throw error;
        },
      ),
    ).rejects.toBe(error);

    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(error, {
      tags: {
        operation: "syncMatchHistory",
        activityType: "syncMatchHistory",
        attempt: 3,
        temporalNamespace: "prod",
        workflowType: "matchIngestWorkflow",
        workflowId: "wf-123",
        runId: "run-456",
        taskQueue: "scout-prod-background",
        reason: "connection-reset",
        failureType: undefined,
        errorCode: "ECONNRESET",
      },
      fingerprint: [
        "temporal-activity-failure",
        "syncMatchHistory",
        "untyped",
        "ECONNRESET",
      ],
    });
  });

  it("respects expectedFailureTypes, cancellation, and explicit markActivityReported", async () => {
    const report = vi.fn();
    const expected = ApplicationFailure.nonRetryable(
      "expected domain outcome",
      "ExpectedOutcome",
    );
    await expect(
      reportActivityFailure(
        { activityType: "check", attempt: 1, maximumAttempts: 1 },
        report,
        async () => {
          throw expected;
        },
        { expectedFailureTypes: new Set(["ExpectedOutcome"]) },
      ),
    ).rejects.toBe(expected);

    const cancelled = new CancelledFailure("cancelled");
    await expect(
      reportActivityFailure(
        { activityType: "check", attempt: 3, maximumAttempts: 3 },
        report,
        async () => {
          throw cancelled;
        },
      ),
    ).rejects.toBe(cancelled);

    const alreadyReported = new Error("already captured");
    await expect(
      reportActivityFailure(
        { activityType: "check", attempt: 3, maximumAttempts: 3 },
        report,
        async () => {
          markActivityReported(alreadyReported);
          throw alreadyReported;
        },
      ),
    ).rejects.toBe(alreadyReported);

    expect(report).not.toHaveBeenCalled();
  });
});
