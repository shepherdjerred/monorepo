import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "./schedule-types.ts";

export const MONARCH_EXPORT_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "monarch-export-daily",
  workflowType: "runMonarchExportWorkflow",
  args: [],
  // 05:00 PT daily — staggered after git-backup (02:00), zfs (03:00),
  // scout-image-gc (04:00), and kometa (04:30), before data-dragon (06:00).
  timing: {
    kind: "cron",
    expression: "0 5 * * *",
    timezone: "America/Los_Angeles",
  },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  workflowExecutionTimeout: "45 minutes",
  memo: "Daily Monarch Money transactions and account balance history export to SeaweedFS monarch-exports",
  initialPauseNote:
    "Awaiting SeaweedFS monarch-exports bucket apply and first credentialed dry-run",
};
