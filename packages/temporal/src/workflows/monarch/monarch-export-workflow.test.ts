import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { describe, expect, test } from "vitest";
import type { MonarchActivities } from "#activities/monarch/monarch-export.ts";
import {
  MONARCH_AUTH_EXPIRED_ERROR_TYPE,
  type MonarchExportResult,
} from "#shared/reports/monarch-export-report.ts";
import type { ReportDeliveryActivities } from "#activities/reports/report-delivery.ts";
import type { ActivityReportInput } from "#shared/reports/report.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";
import { runMonarchExportWorkflow } from "./monarch-export-workflow.ts";

async function executeWithWorkers(input: {
  readonly workflowId: string;
  readonly runMonarchExport: MonarchActivities["runMonarchExport"];
}): Promise<{
  readonly outcome?: MonarchExportResult;
  readonly error?: unknown;
  readonly deliveredReports: ActivityReportInput[];
}> {
  const testEnv = await TestWorkflowEnvironment.createTimeSkipping();
  try {
    const deliveredReports: ActivityReportInput[] = [];
    const reportActivities: Pick<
      ReportDeliveryActivities,
      "deliverActivityReport"
    > = {
      deliverActivityReport: (report) => {
        deliveredReports.push(report);
        return Promise.resolve({
          outcome: "skipped",
          reason: "unchanged",
          reportRunId: `monarch-export:${input.workflowId}`,
          reportType: "monarch-export",
          scheduleId: "monarch-export-daily",
          completedAt: "2026-12-22T13:00:16.000Z",
          observationKey: "obs/1",
        });
      },
    };
    const workflowWorker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowBundle: await workflowBundleFor(
        new URL("../index.ts", import.meta.url).pathname,
      ),
    });
    const monarchWorker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue: TASK_QUEUES.MONARCH,
      activities: { runMonarchExport: input.runMonarchExport },
    });
    const reportsWorker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue: TASK_QUEUES.REPORTS,
      activities: reportActivities,
    });

    try {
      const outcome = await workflowWorker.runUntil(() =>
        monarchWorker.runUntil(() =>
          reportsWorker.runUntil(() =>
            testEnv.client.workflow.execute(runMonarchExportWorkflow, {
              taskQueue: TASK_QUEUES.WORKFLOWS,
              workflowId: input.workflowId,
            }),
          ),
        ),
      );
      return { outcome, deliveredReports };
    } catch (error: unknown) {
      return { error, deliveredReports };
    }
  } finally {
    await testEnv.teardown();
  }
}

describe("runMonarchExportWorkflow", () => {
  test("dispatches runMonarchExport onto monarch queue and delivers report onto reports queue", async () => {
    const fakeResult: MonarchExportResult = {
      startedAt: "2026-12-22T13:00:00.000Z",
      completedAt: "2026-12-22T13:00:15.000Z",
      durationSeconds: 15,
      status: "snapshotted",
      snapshotId: "2026-12-22",
      contentDigest: "a".repeat(64),
      accountCount: 53,
      transactionCount: 11_619,
      balanceRowCount: 27_651,
      totalUploadedBytes: 3_500_000,
      sessionExpiresAt: 1_803_163_602,
    };

    const { outcome, error, deliveredReports } = await executeWithWorkers({
      workflowId: "test-monarch-export-daily",
      runMonarchExport: () => Promise.resolve(fakeResult),
    });

    expect(error).toBeUndefined();
    expect(outcome).toEqual(fakeResult);
    expect(deliveredReports).toHaveLength(1);
    expect(deliveredReports[0]).toMatchObject({
      reportType: "monarch-export",
      scheduleId: "monarch-export-daily",
      execution: "complete",
      verdict: "changed",
    });
  }, 30_000);

  test("does not retry MonarchAuthExpiredError and delivers auth-expired failure report", async () => {
    let attempts = 0;
    const { error, deliveredReports } = await executeWithWorkers({
      workflowId: "test-monarch-export-auth-expired",
      runMonarchExport: () => {
        attempts += 1;
        return Promise.reject(
          ApplicationFailure.nonRetryable(
            "Session expired",
            MONARCH_AUTH_EXPIRED_ERROR_TYPE,
          ),
        );
      },
    });

    expect(error).toBeDefined();
    expect(attempts).toBe(1);
    expect(deliveredReports).toHaveLength(1);
    expect(deliveredReports[0]).toMatchObject({
      reportType: "monarch-export",
      execution: "failed",
      verdict: "attention",
    });
  }, 30_000);
});
