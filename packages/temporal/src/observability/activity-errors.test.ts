import { describe, expect, it, vi } from "vitest";
import {
  ApplicationFailure,
  CancelledFailure,
  CompleteAsyncError,
} from "@temporalio/activity";
import { HA_ENTITY_NOT_FOUND_ERROR_TYPE } from "#shared/infra/ha-errors.ts";
import {
  markActivityReported,
  reportActivityFailure,
} from "./activity-errors.ts";

describe("activity error reporting", () => {
  it("reports one payload-free event on the final bounded attempt and rethrows the original failure", async () => {
    const report = vi.fn();
    const runId = "11111111-1111-4111-8111-111111111111";
    const cause = Object.assign(new Error("private provider response"), {
      code: "ECONNRESET",
    });
    const error = new Error("private request", { cause });
    await expect(
      reportActivityFailure(
        { activityType: "syncData", attempt: 1, maximumAttempts: 3, runId },
        report,
        async () => {
          throw error;
        },
      ),
    ).rejects.toBe(error);
    expect(report).not.toHaveBeenCalled();

    await expect(
      reportActivityFailure(
        { activityType: "syncData", attempt: 3, maximumAttempts: 3, runId },
        report,
        async () => {
          throw error;
        },
      ),
    ).rejects.toBe(error);
    expect(report.mock.calls).toEqual([
      [
        "Temporal activity failed: syncData",
        { runId, attempt: "3", reason: "connection-reset" },
      ],
    ]);
  });

  it("reports single-attempt bounded activities on attempt 1", async () => {
    const report = vi.fn();
    const error = new Error("transient");
    await expect(
      reportActivityFailure(
        { activityType: "syncData", attempt: 1, maximumAttempts: 1 },
        report,
        async () => {
          throw error;
        },
      ),
    ).rejects.toBe(error);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("reports unbounded retries only on attempt 3 and silences attempts 1, 2, and 4+", async () => {
    for (const maximumAttempts of [undefined, 0] as const) {
      const reportedAttempts: string[] = [];
      for (const attempt of [1, 2, 3, 4, 5]) {
        const error = new Error(`attempt-${String(attempt)}`);
        await expect(
          reportActivityFailure(
            { activityType: "syncData", attempt, maximumAttempts },
            (_message, tags) => {
              if (tags["attempt"] !== undefined) {
                reportedAttempts.push(tags["attempt"]);
              }
            },
            async () => {
              throw error;
            },
          ),
        ).rejects.toBe(error);
      }
      expect(reportedAttempts).toEqual(["3"]);
    }
  });

  it("does not report cancellation or async completion signals", async () => {
    const reports: string[] = [];
    for (const error of [
      new CancelledFailure("cancel"),
      new CompleteAsyncError(),
    ]) {
      await expect(
        reportActivityFailure(
          { activityType: "syncData", attempt: 3, maximumAttempts: 3 },
          (message) => reports.push(message),
          async () => {
            throw error;
          },
        ),
      ).rejects.toBe(error);
    }
    expect(reports).toEqual([]);
  });

  it("exempts expected handled Home Assistant missing-entity failures across bounded and unbounded attempts", async () => {
    const reports: string[] = [];
    const missingEntity = ApplicationFailure.retryable(
      "Home Assistant has no entity light.christmas_tree",
      HA_ENTITY_NOT_FOUND_ERROR_TYPE,
    );
    for (const info of [
      { activityType: "getEntityState", attempt: 1, maximumAttempts: 1 },
      { activityType: "getEntityState", attempt: 3, maximumAttempts: 3 },
      { activityType: "getEntityState", attempt: 3 },
    ]) {
      await expect(
        reportActivityFailure(
          info,
          (message) => reports.push(message),
          async () => {
            throw missingEntity;
          },
        ),
      ).rejects.toBe(missingEntity);
    }
    expect(reports).toEqual([]);
  });

  it("keeps the original failure when reporting itself throws", async () => {
    const original = new Error("activity failed");
    await expect(
      reportActivityFailure(
        { activityType: "syncData", attempt: 3, maximumAttempts: 3 },
        () => {
          throw new Error("reporting failed");
        },
        async () => {
          throw original;
        },
      ),
    ).rejects.toBe(original);
  });

  it("reports a final attempt but suppresses a previously captured rethrow", async () => {
    const reports: string[] = [];
    const error = new Error("failed");
    const info = { activityType: "syncData", attempt: 3, maximumAttempts: 3 };
    await expect(
      reportActivityFailure(
        info,
        (message) => reports.push(message),
        async () => {
          throw error;
        },
      ),
    ).rejects.toBe(error);
    await expect(
      reportActivityFailure(
        info,
        (message) => reports.push(message),
        async () => {
          markActivityReported(error);
          throw error;
        },
      ),
    ).rejects.toBe(error);
    expect(reports).toEqual(["Temporal activity failed: syncData"]);
  });

  it("reports nonretryable errors on any attempt, primitive throws on report attempts, and unrelated errors independently across concurrent executions", async () => {
    const reports: string[] = [];
    const failure = ApplicationFailure.nonRetryable("private", "failure");
    const first = reportActivityFailure(
      { activityType: "syncData", attempt: 1, maximumAttempts: 5 },
      (message) => reports.push(message),
      async () => {
        markActivityReported("handled");
        await Promise.resolve();
        throw failure;
      },
    );
    const second = reportActivityFailure(
      { activityType: "syncData", attempt: 3 },
      (message) => reports.push(message),
      async () => {
        markActivityReported("other");
        await Promise.resolve();
        const rejection: unknown = JSON.parse('"primitive"');
        throw rejection;
      },
    );
    const results = await Promise.allSettled([first, second]);
    expect(results.map((result) => result.status)).toEqual([
      "rejected",
      "rejected",
    ]);
    expect(reports).toEqual([
      "Temporal activity failed: syncData",
      "Temporal activity failed: syncData",
    ]);
  });

  it("recognizes an explicitly captured cause without suppressing unrelated failures", async () => {
    const reports: string[] = [];
    const cause = new Error("captured");
    const wrapped = new Error("wrapper", { cause });
    await expect(
      reportActivityFailure(
        { activityType: "syncData", attempt: 3, maximumAttempts: 3 },
        (message) => reports.push(message),
        async () => {
          markActivityReported(cause);
          throw wrapped;
        },
      ),
    ).rejects.toBe(wrapped);
    expect(reports).toEqual([]);
  });
});
