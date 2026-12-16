import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";

export const HUB_RETENTION_PURGE_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "hub-retention-purge",
  workflowType: "runHubRetentionPurge",
  args: [],
  timing: { kind: "interval", every: "1 hour" },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  catchupWindow: "1 hour",
  workflowExecutionTimeout: "5 minutes",
  memo: "Purge expired webhook delivery and ops snapshot rows in Hub (alert-dashboard)",
  initialPauseNote:
    "Awaiting 100% candidate traffic for runHubRetentionPurge; stable workers do not register this Workflow",
};
