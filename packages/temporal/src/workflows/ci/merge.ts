import { proxyActivities, uuid4 } from "@temporalio/workflow";
import type { MergeActivities } from "#activities/ci/merge.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { claimAndRunMerge, claimAndRunMergeTrain } =
  proxyActivities<MergeActivities>({
    taskQueue: TASK_QUEUES.MERGE,
    startToCloseTimeout: "4 minutes",
    scheduleToCloseTimeout: "5 minutes",
    heartbeatTimeout: "35 seconds",
    retry: { maximumAttempts: 1 },
  });
const { recordMergeResult, recordMergeTrainResult } =
  proxyActivities<MergeActivities>({
    taskQueue: TASK_QUEUES.MERGE,
    startToCloseTimeout: "35 seconds",
    scheduleToCloseTimeout: "2 minutes",
    retry: { maximumAttempts: 3, initialInterval: "2 seconds" },
  });

/** Keep the provider result in durable history before acknowledging it in
 * Hub. Only the idempotent result post is eligible for Temporal retries. */
export async function runMergeTick() {
  const deadline = Date.now() + 45_000;
  let processed = 0;
  // Bound both fast and slow drains. Hub excludes deferred batches, and
  // the final in-flight operation retains its full result delivery budget.
  while (processed < 12 && Date.now() < deadline) {
    const result = await claimAndRunMerge(uuid4(), uuid4());
    if (result !== null) {
      await recordMergeResult(result);
      processed++;
      if (result.outcome.kind === "unknown") break;
      continue;
    }
    const trainResult = await claimAndRunMergeTrain(uuid4(), uuid4());
    if (trainResult === null) break;
    await recordMergeTrainResult(trainResult);
    processed++;
    if (trainResult.outcome.kind === "unknown") break;
  }
  return { processed };
}
