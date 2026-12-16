import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";

export const STARLIGHT_KARMA_RECAP_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "starlight-karma-recap",
  workflowType: "runStarlightKarmaRecap",
  args: [],
  timing: { kind: "interval", every: "1 minute" },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  catchupWindow: "1 minute",
  workflowExecutionTimeout: "1 minute",
  memo: "Trigger due weekly/monthly karma recap passes on Starlight Karma Bot",
  initialPauseNote:
    "Awaiting 100% candidate traffic for runStarlightKarmaRecap; stable workers do not register this Workflow",
};
