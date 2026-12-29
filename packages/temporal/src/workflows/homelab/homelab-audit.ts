import { rethrowReportDeliveryFailure } from "#workflows/scout/report-delivery.ts";
import { deprecatePatch, proxyActivities } from "@temporalio/workflow";
import type { HomelabAuditActivities } from "#activities/homelab/homelab-audit.ts";
import type { HomelabAuditCollectorActivities } from "#activities/homelab/homelab-audit-collectors.ts";
import { buildHomelabAuditReport } from "#shared/reports/homelab-audit-report.ts";
import type { ReportDeliveryActivities } from "#activities/reports/report-delivery.ts";
import type { ActivityReportInput } from "#shared/reports/report.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { reportActivityTaskQueue } from "#workflows/scout/report-activity-queue.ts";
import { setWorkflowPhase } from "@scout-for-lol/temporal/workflow-ui-interceptor";
import {
  REPORT_DELIVERY_ACTIVITY_RETRY,
  REPORT_DELIVERY_ACTIVITY_START_TO_CLOSE_MS,
} from "#shared/reports/report-delivery-policy.ts";

const RETRY = {
  maximumAttempts: 3,
  initialInterval: "1 minute" as const,
  backoffCoefficient: 2,
  maximumInterval: "10 minutes" as const,
};

const { synthesizeHomelabAuditEvidence } =
  proxyActivities<HomelabAuditActivities>({
    taskQueue: TASK_QUEUES.INFRA,
    startToCloseTimeout: "2 minutes",
    retry: { maximumAttempts: 2 },
  });
const { collectHomelabAuditEvidence } =
  proxyActivities<HomelabAuditCollectorActivities>({
    taskQueue: TASK_QUEUES.INFRA,
    startToCloseTimeout: "8 minutes",
    heartbeatTimeout: "2 minutes",
    retry: RETRY,
  });
export type RunHomelabAuditWorkflowInput = {
  date?: string;
};

function failureReport(startedAt: string, error: unknown): ActivityReportInput {
  const message = error instanceof Error ? error.message : String(error);
  const observedAt = new Date().toISOString();
  return {
    reportType: "homelab-audit",
    title: "Daily homelab audit",
    scheduleId: "homelab-audit-daily",
    startedAt,
    execution: "failed",
    verdict: "inconclusive",
    headline:
      "Homelab evidence collection failed; no clean conclusion was made.",
    checks: [
      {
        id: "collector-run",
        label: "Homelab evidence collectors",
        required: true,
        status: "failed",
        summary: message,
        evidenceReceiptIds: ["collector-failure"],
      },
    ],
    evidence: [
      {
        id: "collector-failure",
        source: "homelab audit workflow",
        observedAt,
        status: "failure",
        excerpt: message.slice(0, 2000),
      },
    ],
    findings: [],
    limitations: [
      "The six required collectors did not all return typed results.",
    ],
    actions: ["Inspect the failed activity and rerun the schedule."],
    provenance: { source: "homelab audit workflow" },
  };
}

export async function runHomelabAuditWorkflow(
  _input: RunHomelabAuditWorkflowInput = {},
  reportTaskQueue?: string,
): Promise<void> {
  deprecatePatch("homelab-audit-deterministic-v1");
  const { deliverActivityReport } = proxyActivities<ReportDeliveryActivities>({
    taskQueue: reportActivityTaskQueue(reportTaskQueue),
    startToCloseTimeout: REPORT_DELIVERY_ACTIVITY_START_TO_CLOSE_MS,
    retry: REPORT_DELIVERY_ACTIVITY_RETRY,
  });
  const startedAt = new Date().toISOString();
  try {
    setWorkflowPhase("**Phase:** collecting homelab evidence");
    const collection = await collectHomelabAuditEvidence();
    setWorkflowPhase("**Phase:** synthesizing homelab findings");
    const synthesis = await synthesizeHomelabAuditEvidence(collection);
    setWorkflowPhase("**Phase:** delivering the homelab audit report");
    await deliverActivityReport(buildHomelabAuditReport(collection, synthesis));
  } catch (error) {
    rethrowReportDeliveryFailure(error);
    await deliverActivityReport(failureReport(startedAt, error));
    throw error;
  }
}
