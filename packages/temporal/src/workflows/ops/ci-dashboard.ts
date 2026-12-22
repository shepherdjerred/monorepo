import { proxyActivities } from "@temporalio/workflow";
import type { OpsCiDashboardActivities } from "#activities/ops/ci-dashboard/activities.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { collectAndPublishCiDashboard } =
  proxyActivities<OpsCiDashboardActivities>({
    taskQueue: TASK_QUEUES.OPS,
    startToCloseTimeout: "60 seconds",
    scheduleToCloseTimeout: "65 seconds",
    retry: { maximumAttempts: 2, initialInterval: "5 seconds" },
  });

const { refreshCiDashboardTimings } = proxyActivities<OpsCiDashboardActivities>(
  {
    taskQueue: TASK_QUEUES.OPS,
    startToCloseTimeout: "120 seconds",
    scheduleToCloseTimeout: "170 seconds",
    retry: { maximumAttempts: 2, initialInterval: "5 seconds" },
  },
);

export async function runOpsCiDashboard(): Promise<void> {
  await collectAndPublishCiDashboard();
}

export async function runOpsCiDashboardTimings(): Promise<void> {
  await refreshCiDashboardTimings();
}
