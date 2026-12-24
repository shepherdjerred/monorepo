import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";

// Same window as CATCHUP_TIGHT in schedule-definitions.ts; declared locally
// to avoid a circular import with schedule-definitions.ts.
const CATCHUP_TIGHT = "5 minutes" as const;

export const AGENTS_DISPATCH_TICK_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "agents-dispatch-tick",
  workflowType: "runAgentsDispatchTickWorkflow",
  args: [],
  timing: { kind: "interval", every: "2 minutes" },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  catchupWindow: CATCHUP_TIGHT,
  workflowExecutionTimeout: "2 minutes",
  memo: "Reconcile active agent runs and dispatch queued Tracker issues to Herdr workers",
};
