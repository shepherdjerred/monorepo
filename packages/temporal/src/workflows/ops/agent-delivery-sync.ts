import { proxyActivities } from "@temporalio/workflow";
import type * as activities from "#activities/ops/agents/delivery-sync.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { syncAgentDelivery } = proxyActivities<typeof activities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "3 minutes",
  scheduleToCloseTimeout: "4 minutes",
  retry: { maximumAttempts: 3 },
});

export async function runAgentDeliverySync(): Promise<
  Awaited<ReturnType<typeof syncAgentDelivery>>
> {
  return syncAgentDelivery();
}
