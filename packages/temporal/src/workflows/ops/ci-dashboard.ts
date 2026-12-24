import { proxyActivities } from "@temporalio/workflow";
import type { OpsCiDashboardActivities } from "#activities/ops/ci-dashboard/activities.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { FIRST_PARTY_OUTAGE_RETRY } from "#workflows/infra/first-party-retry.ts";

// The next one-minute tick is the retry: outlasting a Hub or Woodpecker
// restart here would only skip ticks that carry a fresher sample.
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
    // Hub keeps one timings row and ignores an older sample.
    retry: FIRST_PARTY_OUTAGE_RETRY,
  },
);

export async function runOpsCiDashboard(): Promise<void> {
  await collectAndPublishCiDashboard();
}

export async function runOpsCiDashboardTimings(): Promise<void> {
  await refreshCiDashboardTimings();
}
