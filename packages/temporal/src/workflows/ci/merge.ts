import { patched, proxyActivities, uuid4 } from "@temporalio/workflow";
import type { MergeActivities } from "#activities/ci/merge.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const PRIORITIZE_TRAINS_PATCH = "merge-tick-prioritize-trains-v1";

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

async function runOneTrainStep(): Promise<"processed" | "unknown" | "idle"> {
  const trainResult = await claimAndRunMergeTrain(uuid4(), uuid4());
  if (trainResult === null) return "idle";
  await recordMergeTrainResult(trainResult);
  return trainResult.outcome.kind === "unknown" ? "unknown" : "processed";
}

async function runOneBatchStep(): Promise<
  "processed" | "recheck-trains" | "unknown" | "idle"
> {
  const result = await claimAndRunMerge(uuid4(), uuid4());
  if (result === null) return "idle";
  await recordMergeResult(result);
  if (result.outcome.kind === "unknown") return "unknown";
  if (
    result.outcome.kind === "ready" ||
    result.outcome.kind === "needs-train"
  ) {
    return "recheck-trains";
  }
  return "processed";
}

async function runLegacyMergeTick(deadline: number) {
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

async function runPrioritizedMergeTick(deadline: number) {
  let processed = 0;
  let trainsExhausted = false;
  // Bound both fast and slow drains. Prioritize train work ahead of batch
  // polling so pending batches cannot starve Merge Train assembly,
  // verification, or landing; re-check trains if a batch becomes eligible.
  while (processed < 12 && Date.now() < deadline) {
    const trainStep = trainsExhausted ? "idle" : await runOneTrainStep();
    if (trainStep === "unknown") {
      processed++;
      break;
    }
    if (trainStep === "processed") {
      processed++;
      continue;
    }
    trainsExhausted = true;
    const batchStep = await runOneBatchStep();
    if (batchStep === "idle") break;
    processed++;
    if (batchStep === "unknown") break;
    if (batchStep === "recheck-trains") trainsExhausted = false;
  }
  return { processed };
}

/** Keep the provider result in durable history before acknowledging it in
 * Hub. Only the idempotent result post is eligible for Temporal retries. */
export async function runMergeTick() {
  const deadline = Date.now() + 45_000;
  if (!patched(PRIORITIZE_TRAINS_PATCH)) {
    return await runLegacyMergeTick(deadline);
  }
  return await runPrioritizedMergeTick(deadline);
}
