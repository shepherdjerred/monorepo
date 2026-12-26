import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";

export const STORM_STAFF_RETENTION_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "storm-staff-retention",
  workflowType: "runStormStaffRetention",
  args: [],
  // Between the 06:15 and 12:15 UTC backups, when few players are online.
  timing: { kind: "cron", expression: "20 10 * * *", timezone: "UTC" },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  catchupWindow: "1 hour",
  workflowExecutionTimeout: "3 hours",
  memo: "Expire Storm Stats safety records older than 30 days; the storm-stats-staff-retention-mode flag chooses off, report or delete",
  initialPauseNote:
    "Awaiting 100% candidate traffic for runStormStaffRetention; stable workers do not register this Workflow",
};
