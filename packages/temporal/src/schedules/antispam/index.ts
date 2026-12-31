import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { schedulesInNamespace } from "#schedules/schedule-types.ts";

export const ANTISPAM_SCHEDULES = schedulesInNamespace("prod", [
  {
    id: "antispam-reconcile",
    workflowType: "runAntispamReconcileWorkflow",
    args: [],
    timing: {
      kind: "cron",
      expression: "*/15 * * * *",
      timezone: "UTC",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "10 minutes",
    memo: "Reconcile inbox messages and shadow/active antispam classifications every 15 minutes",
  },
  {
    id: "antispam-daily-maintenance",
    workflowType: "runAntispamDailyMaintenanceWorkflow",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 11 * * *",
      timezone: "UTC",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "30 minutes",
    memo: "Daily antispam database retention cleanup and classifier calibration maintenance (03:00–04:00 PT)",
  },
]);
