import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";

export const MERGE_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "merge-tick",
  workflowType: "runMergeTick",
  args: [],
  timing: { kind: "interval", every: "30 seconds" },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  catchupWindow: "1 minute",
  workflowExecutionTimeout: "6 minutes",
  memo: "Drain bounded, single-use Merge provider operations through Hub",
  initialPauseNote:
    "Merge requires explicit cutover after worker deployment and isolated credential provisioning",
};
