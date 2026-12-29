import { proxyActivities } from "@temporalio/workflow";
import type { ReportFreshnessActivities } from "#activities/reports/report-freshness.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { FIRST_PARTY_OUTAGE_RETRY } from "#workflows/infra/first-party-retry.ts";

const { inspectReportFreshness } = proxyActivities<ReportFreshnessActivities>({
  taskQueue: TASK_QUEUES.REPORTS,
  startToCloseTimeout: "5 minutes",
  heartbeatTimeout: "2 minutes",
  // Below the 15-minute cadence, so a slow inspection never skips a tick.
  scheduleToCloseTimeout: "10 minutes",
  // Reads, gauges and an etag-guarded backfill checkpoint: safe to repeat.
  retry: FIRST_PARTY_OUTAGE_RETRY,
});

export async function monitorReportFreshness(): Promise<void> {
  await inspectReportFreshness();
}
