import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { schedulesInNamespace } from "#schedules/schedule-types.ts";

/** Schedules served by Streambot's authenticated internal listener on the isolated queue. */
export const STREAMBOT_SCHEDULES = schedulesInNamespace("prod", [
  {
    id: "streambot-lol-playback",
    workflowType: "reconcileStreambotPlaybackWorkflow",
    args: [],
    timing: { kind: "interval", every: "1 minute" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "2 minutes",
    catchupWindow: "1 minute",
    initialPauseNote:
      "Awaiting Streambot scheduling listener, dedicated worker and credentials",
    memo: "Reconcile explicitly scheduled LoL series against live matches, listeners and playback ownership",
  },
  {
    id: "streambot-sports-refresh",
    workflowType: "refreshStreambotSportsListingsWorkflow",
    args: [],
    // Every 2 minutes from 06:00 to 00:59 Pacific: European football mornings through late West
    // Coast games. Overnight there is nobody to serve, so the cache simply goes cold.
    timing: {
      kind: "cron",
      expression: "*/2 0,6-23 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "2 minutes",
    catchupWindow: "1 minute",
    memo: "Warm Streambot's per-provider sports listing cache and its PinchTab browser before viewers ask",
  },
]);
