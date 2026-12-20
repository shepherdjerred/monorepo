import { log, proxyActivities } from "@temporalio/workflow";
import type { AnthropicBatchReconciliationActivities } from "#activities/ops/llm/reconcile-anthropic-batches.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { reconcileAnthropicBatches } =
  proxyActivities<AnthropicBatchReconciliationActivities>({
    taskQueue: TASK_QUEUES.INFRA,
    startToCloseTimeout: "9 minutes",
    retry: {
      // A later scheduled run resumes anything left in the durable ledger.
      maximumAttempts: 1,
    },
  });

export async function runAnthropicBatchReconciliation() {
  const result = await reconcileAnthropicBatches();
  if (result.failed.length > 0 || result.unresolved_submissions > 0) {
    log.warn("Anthropic batch reconciliation needs attention", result);
  }
  return result;
}
