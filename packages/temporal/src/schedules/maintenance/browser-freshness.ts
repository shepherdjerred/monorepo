import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";

export const BROWSER_FRESHNESS_CHECK_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "browser-freshness-check",
  workflowType: "runBrowserFreshnessCheck",
  args: [],
  timing: {
    kind: "cron",
    expression: "30 8 * * 1",
    timezone: "America/Los_Angeles",
  },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  catchupWindow: "1 hour",
  workflowExecutionTimeout: "5 minutes",
  memo: "Weekly browser freshness check: compare Chromium/uBOL pins against upstream stable and run cluster doctor",
  initialPauseNote:
    "Awaiting worker deployment carrying runBrowserFreshnessCheck and browser/prod activation",
};
