import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { schedulesInNamespace } from "./schedule-types.ts";

export const STORM_FORUM_SCHEDULES = schedulesInNamespace("prod", [
  {
    id: "storm-forum-prod-housekeeping",
    workflowType: "maintainStormForumWorkflow",
    args: ["prod"],
    timing: {
      kind: "cron" as const,
      expression: "* * * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "5 minutes" as const,
    memo: "XenForo deferred jobs, managed registration policy, and direct Minecraft backend status",
  },
]);
