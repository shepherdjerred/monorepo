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

/**
 * Declarative Temporal schedules for the personal finance pipeline.
 * Both schedules declare `initialPauseNote` so Temporal registers them
 * paused (`paused: true`) by default until `FINANCE_ACTIVE` is enabled
 * and connector / mailbox credentials are provisioned.
 */
export const FINANCE_SCHEDULES: readonly ScheduleDefinition[] = [
  {
    namespace: "prod",
    id: "finance-daily-pipeline",
    workflowType: "financeDailyPipelineWorkflow",
    args: [{}],
    // 05:30 PT daily — staggered after monarch-export-daily (05:00) and before
    // scout-data-dragon (06:00).
    timing: {
      kind: "cron",
      expression: "30 5 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "45 minutes",
    memo: "Daily personal finance pipeline: Tier 1-4 connector sync, mailbox cursor ingest, Tier 1-3 enrichment, and adapter health verification",
    initialPauseNote:
      "Paused until FINANCE_ACTIVE is enabled and finance-collector credentials are provisioned",
  },
  {
    namespace: "prod",
    id: "finance-mailbox-safety-sweep",
    workflowType: "mailboxSafetySweepWorkflow",
    args: [{}],
    timing: {
      kind: "interval",
      every: "30 minutes",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "15 minutes",
    memo: "Periodic monotonic eventSeq cursor reconciliation sweep for finance-relevant mailbox events",
    initialPauseNote:
      "Paused until FINANCE_ACTIVE is enabled and mailbox read_only token is provisioned",
  },
];
