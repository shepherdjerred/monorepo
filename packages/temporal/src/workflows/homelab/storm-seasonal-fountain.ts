import { ApplicationFailure, log, proxyActivities } from "@temporalio/workflow";
import type { StormFountainActivities } from "#activities/homelab/storm-seasonal-fountain.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { reconcileStormFountain } = proxyActivities<StormFountainActivities>({
  taskQueue: TASK_QUEUES.MINING_RESET,
  startToCloseTimeout: "45 seconds",
  scheduleToCloseTimeout: "3 minutes",
  retry: { maximumAttempts: 3, initialInterval: "10 seconds" },
});

export async function runStormFountainReconciliationWorkflow() {
  const result = await reconcileStormFountain();
  log.info("The Storm seasonal fountain reconciliation", { result });
  if (result === "DRIFT") {
    throw ApplicationFailure.nonRetryable(
      "Spawn Town fountain differs from the reviewed fountain and lantern states",
    );
  }
  return result;
}
