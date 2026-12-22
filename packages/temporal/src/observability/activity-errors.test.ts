import { describe, expect, it, vi } from "vitest";
import { ApplicationFailure, CancelledFailure } from "@temporalio/activity";
import {
  markActivityReported,
  reportActivityFailure,
} from "./activity-errors.ts";

describe("activity error reporting", () => {
  it("reports one payload-free event and rethrows the original failure", async () => {
    const report = vi.fn();
    const runId = "11111111-1111-4111-8111-111111111111";
    const cause = Object.assign(new Error("private provider response"), {
      code: "ECONNRESET",
    });
    const error = new Error("private request", { cause });
    await expect(
      reportActivityFailure(
        { activityType: "syncData", attempt: 1, runId },
        report,
        async () => {
          throw error;
        },
      ),
    ).rejects.toBe(error);
    expect(report.mock.calls).toEqual([
      [
        "Temporal activity failed: syncData",
        { runId, attempt: "1", reason: "connection-reset" },
      ],
    ]);
  });
  it("does not report retries or cancellation", async () => {
    const reports: string[] = [];
    for (const [attempt, error] of [
      [2, new Error("retry")],
      [1, new CancelledFailure("cancel")],
    ] as const) {
      await expect(
        reportActivityFailure(
          { activityType: "syncData", attempt },
          (message) => reports.push(message),
          async () => {
            throw error;
          },
        ),
      ).rejects.toBe(error);
    }
    expect(reports).toEqual([]);
  });
  it("keeps the original failure when reporting itself throws", async () => {
    const original = new Error("activity failed");
    await expect(
      reportActivityFailure(
        { activityType: "syncData", attempt: 1 },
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
  it("reports nonretryable errors, primitive throws, and unrelated errors independently across concurrent executions", async () => {
    const reports: string[] = [];
    const info = { activityType: "syncData", attempt: 2 };
    const failure = ApplicationFailure.nonRetryable("private", "failure");
    const first = reportActivityFailure(
      info,
      (message) => reports.push(message),
      async () => {
        markActivityReported("handled");
        await Promise.resolve();
        throw failure;
      },
    );
    const second = reportActivityFailure(
      { ...info, attempt: 1 },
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
        { activityType: "syncData", attempt: 1 },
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
