import { ApplicationFailure, log, proxyActivities } from "@temporalio/workflow";
import type { StormSeasonalWorldActivities } from "#activities/homelab/storm-seasonal-world.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { reconcileStormSeasonalWorld } =
  proxyActivities<StormSeasonalWorldActivities>({
    taskQueue: TASK_QUEUES.MINING_RESET,
    startToCloseTimeout: "45 seconds",
    scheduleToCloseTimeout: "3 minutes",
    retry: { maximumAttempts: 3, initialInterval: "10 seconds" },
  });

export async function runStormSeasonalWorldReconciliationWorkflow() {
  const result = await reconcileStormSeasonalWorld();
  log.info("The Storm seasonal world reconciliation", { result });
  if (result === "DRIFT") {
    throw ApplicationFailure.nonRetryable(
      "Spawn seasonal world overlay differs from the reviewed overlay and baseline states",
    );
  }
  return result;
}
