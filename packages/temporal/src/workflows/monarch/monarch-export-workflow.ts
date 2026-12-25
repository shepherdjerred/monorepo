import { proxyActivities } from "@temporalio/workflow";
import type { MonarchActivities } from "#activities/monarch/monarch-export.ts";
import {
  buildMonarchExportFailureReport,
  buildMonarchExportReport,
  type MonarchExportResult,
} from "#shared/reports/monarch-export-report.ts";
import type { ReportDeliveryActivities } from "#activities/reports/report-delivery.ts";
import {
  REPORT_DELIVERY_ACTIVITY_RETRY,
  REPORT_DELIVERY_ACTIVITY_START_TO_CLOSE_MS,
} from "#shared/reports/report-delivery-policy.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { reportActivityTaskQueue } from "#workflows/scout/report-activity-queue.ts";
import { rethrowReportDeliveryFailure } from "#workflows/scout/report-delivery.ts";

const { runMonarchExport } = proxyActivities<MonarchActivities>({
  taskQueue: TASK_QUEUES.MONARCH,
  startToCloseTimeout: "30 minutes",
  heartbeatTimeout: "2 minutes",
  retry: {
    maximumAttempts: 3,
    initialInterval: "2 minutes",
    backoffCoefficient: 2,
    maximumInterval: "10 minutes",
    nonRetryableErrorTypes: ["MonarchAuthExpiredError"],
  },
});

export async function runMonarchExportWorkflow(
  reportTaskQueue?: string,
): Promise<MonarchExportResult> {
  const { deliverActivityReport } = proxyActivities<ReportDeliveryActivities>({
    taskQueue: reportActivityTaskQueue(reportTaskQueue),
    startToCloseTimeout: REPORT_DELIVERY_ACTIVITY_START_TO_CLOSE_MS,
    retry: REPORT_DELIVERY_ACTIVITY_RETRY,
  });

  const startedAt = new Date().toISOString();
  let result: MonarchExportResult;
  try {
    result = await runMonarchExport();
  } catch (error: unknown) {
    rethrowReportDeliveryFailure(error);
    await deliverActivityReport(
      buildMonarchExportFailureReport(
        startedAt,
        new Date().toISOString(),
        error,
      ),
    );
    throw error;
  }

  await deliverActivityReport(buildMonarchExportReport(result));
  return result;
}
