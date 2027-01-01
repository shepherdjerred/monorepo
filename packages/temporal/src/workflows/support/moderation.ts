import { proxyActivities } from "@temporalio/workflow";
import type { drainSupportModeration } from "#activities/support/moderation.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const activity = proxyActivities<{
  drainSupportModeration: typeof drainSupportModeration;
}>({
  taskQueue: TASK_QUEUES.OPS,
  startToCloseTimeout: "1 minute",
  scheduleToCloseTimeout: "90 seconds",
  retry: { maximumAttempts: 1 },
});

export async function runSupportModeration() {
  return activity.drainSupportModeration();
}
