import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";

// Every ten minutes (RERUN_CHECK_INTERVAL_MS). Offset from the hour and the
// half hour, when most schedules start.
export const SCHEDULE_RERUNS_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "temporal-schedule-reruns",
  workflowType: "runScheduleReruns",
  args: [],
  timing: {
    kind: "cron",
    expression: "7-59/10 * * * *",
    timezone: "America/Los_Angeles",
  },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  catchupWindow: "5 minutes",
  workflowExecutionTimeout: "10 minutes",
  memo: "Runs an opted-in schedule again after a transient failure, within its declared budget",
  initialPauseNote:
    "Awaiting 100% candidate traffic for runScheduleReruns; stable workers do not register this Workflow",
};
