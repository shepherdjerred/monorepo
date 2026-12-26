import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";

/** Reads an hour of terminations, so a missed run loses nothing. */
export const CONTAINER_FAULT_WATCH_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "container-fault-watch",
  workflowType: "runContainerFaultWatch",
  args: [],
  timing: { kind: "interval", every: "5 minutes" },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  catchupWindow: "5 minutes",
  workflowExecutionTimeout: "4 minutes",
  memo: "Report first-party containers that ran out of memory, crashed or are stuck to Errors",
  initialPauseNote:
    "Awaiting 100% candidate traffic for runContainerFaultWatch; stable workers do not register this Workflow",
};
