import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "./schedule-types.ts";

export const LITTER_ROBOT_METRICS_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "litter-robot-metrics",
  workflowType: "runLitterRobotMetricsPoll",
  args: [],
  timing: { kind: "interval", every: "2 minutes" },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  workflowExecutionTimeout: "1 minute",
  memo: "Polls Whisker Litter-Robot 5 diagnostics and Home Assistant state on temporal-home-worker and publishes petcare_* Prometheus metrics",
};
