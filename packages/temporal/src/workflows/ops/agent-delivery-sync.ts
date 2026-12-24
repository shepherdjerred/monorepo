import { proxyActivities } from "@temporalio/workflow";
import type * as activities from "#activities/ops/agents/delivery-sync.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { FIRST_PARTY_OUTAGE_RETRY } from "#workflows/infra/first-party-retry.ts";

const { syncAgentDelivery } = proxyActivities<typeof activities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "3 minutes",
  scheduleToCloseTimeout: "4 minutes",
  // Link upserts, the stale sweep and wakeups are all keyed, so a repeat is safe.
  retry: FIRST_PARTY_OUTAGE_RETRY,
});

export async function runAgentDeliverySync(): Promise<
  Awaited<ReturnType<typeof syncAgentDelivery>>
> {
  return syncAgentDelivery();
}
