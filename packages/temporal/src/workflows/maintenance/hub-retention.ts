import { log, proxyActivities } from "@temporalio/workflow";
import type { HubRetentionActivities } from "#activities/maintenance/hub-retention.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { purgeHubRetention } = proxyActivities<HubRetentionActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "1 minute",
  retry: {
    maximumAttempts: 2,
    initialInterval: "15 seconds",
    maximumInterval: "1 minute",
  },
});

export async function runHubRetentionPurge() {
  const result = await purgeHubRetention();
  log.info("Hub retention purge completed", result);
  return result;
}
