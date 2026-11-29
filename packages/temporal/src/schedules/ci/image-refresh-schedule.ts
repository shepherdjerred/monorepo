import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";

/** Keep a single weekly occurrence while verified images are being built. */
export const IMAGE_REFRESH_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "image-os-package-refresh-weekly",
  workflowType: "runImageRefreshWorkflow",
  args: [],
  timing: {
    kind: "cron",
    expression: "0 3 * * 0",
    timezone: "America/Los_Angeles",
  },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  // An admitted Job can wait in Kueue before its own deadline starts. Keep
  // observing until Delivery can settle it instead of abandoning ownership.
  memo: "Weekly verified rebuild of first-party images to refresh operating-system packages",
};
