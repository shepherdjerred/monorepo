import { proxyActivities } from "@temporalio/workflow";
import type {
  LitterRobotMetricsActivities,
  LitterRobotMetricsPollResult,
} from "#activities/ha/litter-robot-metrics.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

// One Activity fetches Home Assistant states and Whisker LR5 diagnostics on
// temporal-home-worker and publishes all petcare_* gauges in one synchronous
// block. A source failure is recorded via petcare_source_up=0 rather than
// failing the workflow, so LitterRobotDiagnosticsStale owns staleness paging.
// Retries therefore cover only a lost worker; the next two-minute tick covers
// a Home Assistant or Whisker outage.
const { pollLitterRobotMetrics } =
  proxyActivities<LitterRobotMetricsActivities>({
    taskQueue: TASK_QUEUES.HOME,
    startToCloseTimeout: "25 seconds",
    retry: {
      maximumAttempts: 2,
      initialInterval: "5 seconds",
    },
  });

/**
 * Poll Whisker Litter-Robot 5 diagnostics and Home Assistant state to publish
 * `petcare_*` Prometheus metrics from `temporal-home-worker`.
 */
export async function runLitterRobotMetricsPoll(): Promise<LitterRobotMetricsPollResult> {
  return pollLitterRobotMetrics();
}
