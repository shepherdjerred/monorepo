import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { schedulesInNamespace } from "./schedule-types.ts";
import { RERUN_DAILY_JOB } from "#schedules/reruns/policy.ts";

export const ANALYTICS_SCHEDULES = schedulesInNamespace("prod", [
  {
    id: "analytics-maintenance",
    workflowType: "runAnalyticsMaintenanceWorkflow",
    args: [],
    timing: {
      kind: "cron",
      expression: "30 8 * * *",
      timezone: "UTC",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // Three 5-minute activity attempts plus exponential backoff fit inside 20m.
    workflowExecutionTimeout: "20 minutes",
    rerunAfterFailure: RERUN_DAILY_JOB,
    memo: "Daily Analytics partition pre-creation (4 months ahead), 24-month retention pruning, and 3-day rollup refresh",
  },
  {
    id: "analytics-pinterest-sync",
    workflowType: "runAnalyticsPinterestSyncWorkflow",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 9 * * *",
      timezone: "UTC",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    // Three 10-minute activity attempts plus up to 5-minute backoff fit inside 40m.
    workflowExecutionTimeout: "40 minutes",
    memo: "Daily Pinterest Ads v5 campaigns, ad groups, ads, and rolling 30-day metrics sync into Analytics",
  },
  {
    id: "analytics-storm-discord-invites-sync",
    workflowType: "runStormDiscordInvitesSyncWorkflow",
    args: [],
    timing: {
      kind: "cron",
      expression: "15 * * * *",
      timezone: "UTC",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "15 minutes",
    memo: "Hourly snapshot of The Storm per-surface Discord invite uses into Analytics and Prometheus",
  },
]);
