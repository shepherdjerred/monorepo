import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ActivityFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import type { HomelabAuditCollection } from "#activities/homelab/homelab-audit-collectors.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { runHomelabAuditWorkflow } from "./homelab-audit.ts";
import {
  createReportCapture,
  runWithReportWorker,
} from "#workflows/test-support.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const TASK_QUEUE_PREFIX = "homelab-audit-test";
const OBSERVED_AT = "2026-05-09T13:30:00.000Z";

let testEnv: TestWorkflowEnvironment;

beforeAll(async () => {
  testEnv = await TestWorkflowEnvironment.createTimeSkipping();
}, 60_000);

afterAll(async () => {
  await testEnv.teardown();
});

function collection(): HomelabAuditCollection {
  const ids = [
    "prometheus-alerts",
    "alerts-occurrences",
    "temporal-health",
    "kubernetes-health",
    "argocd-health",
    "ci-main",
  ];
  return {
    startedAt: OBSERVED_AT,
    completedAt: "2026-05-09T13:31:00.000Z",
    checks: ids.map((id) => ({
      id,
      label: id,
      required: true,
      status: "passed",
      summary: "complete",
      evidenceReceiptIds: [`${id}-evidence`],
    })),
    evidence: ids.map((id) => ({
      id: `${id}-evidence`,
      source: id,
      observedAt: OBSERVED_AT,
      status: "success",
      excerpt: "typed fixture",
    })),
    findings: [],
    limitations: [],
  };
}

describe("runHomelabAuditWorkflow", () => {
  it("delivers one clean report after all six collectors pass", async () => {
    const taskQueue = TASK_QUEUES.INFRA;
    const reportTaskQueue = `${TASK_QUEUE_PREFIX}-reports-${crypto.randomUUID()}`;
    const { reports, deliverActivityReport } = createReportCapture("report-1");
    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue: taskQueue,
      workflowBundle: await workflowBundleFor(
        new URL("../index.ts", import.meta.url).pathname,
      ),
      activities: {
        collectHomelabAuditEvidence: async () => collection(),
        synthesizeHomelabAuditEvidence: async () => "All checks completed.",
        deliverActivityReport,
      },
    });

    await runWithReportWorker(testEnv, worker, deliverActivityReport, {
      reportTaskQueue,
      runWorkflow: () =>
        testEnv.client.workflow.execute(runHomelabAuditWorkflow, {
          args: [{ date: "2026-05-09" }, reportTaskQueue],
          taskQueue: taskQueue,
          workflowId: `test-homelab-clean-${crypto.randomUUID()}`,
        }),
    });

    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      execution: "complete",
      verdict: "clear",
      scheduleId: "homelab-audit-daily",
      synthesis: "All checks completed.",
    });
  }, 30_000);

  it("delivers a failed report before rethrowing collector failure", async () => {
    const taskQueue = TASK_QUEUES.INFRA;
    const reportTaskQueue = `${TASK_QUEUE_PREFIX}-reports-${crypto.randomUUID()}`;
    const { reports, deliverActivityReport } = createReportCapture("report-2");
    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue: taskQueue,
      workflowBundle: await workflowBundleFor(
        new URL("../index.ts", import.meta.url).pathname,
      ),
      activities: {
        collectHomelabAuditEvidence: () => {
          throw new Error("collector unavailable");
        },
        deliverActivityReport,
      },
    });

    let failure: unknown;
    try {
      await runWithReportWorker(testEnv, worker, deliverActivityReport, {
        reportTaskQueue,
        runWorkflow: () =>
          testEnv.client.workflow.execute(runHomelabAuditWorkflow, {
            args: [{}, reportTaskQueue],
            taskQueue: taskQueue,
            workflowId: `test-homelab-failed-${crypto.randomUUID()}`,
          }),
      });
    } catch (error: unknown) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(Error);
    if (!(failure instanceof Error)) throw new TypeError("expected failure");
    expect(failure.cause).toBeInstanceOf(ActivityFailure);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      execution: "failed",
      verdict: "inconclusive",
    });
  }, 30_000);
});
