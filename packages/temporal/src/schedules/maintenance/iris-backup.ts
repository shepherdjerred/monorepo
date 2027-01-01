import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";

export const IRIS_BACKUP_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "iris-backup-daily",
  workflowType: "runIrisBackupWorkflow",
  args: [],
  timing: {
    kind: "cron",
    expression: "30 4 * * *",
    timezone: "America/Los_Angeles",
  },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  // Five 20-minute attempts with about an hour of backoff, plus time behind
  // the Git backup, which shares the queue.
  workflowExecutionTimeout: "7 hours",
  memo: "Daily encrypted copy of the Iris home to SeaweedFS, 30 kept",
};
