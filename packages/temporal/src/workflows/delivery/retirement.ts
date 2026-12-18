import { deprecatePatch, proxyActivities } from "@temporalio/workflow";
import type { DeliveryActivities } from "#activities/delivery/index.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const retirement = proxyActivities<DeliveryActivities>({
  taskQueue: TASK_QUEUES.DELIVERY,
  startToCloseTimeout: "3 minutes",
  retry: {
    initialInterval: "5s",
    maximumInterval: "20s",
    maximumAttempts: 2,
  },
});

/**
 * Once per dispatch tick, after the accepted-selection observations: a
 * drained retained host is proposed for guarded retirement (AI-472). The
 * proposal's failure is reported after dispatch like an observation failure.
 */
export async function proposeDrainedRetirements(): Promise<unknown[]> {
  deprecatePatch("delivery-auto-retire-v1");
  try {
    await retirement.retireDrainedWorkerHosts();
    return [];
  } catch (error) {
    return [error];
  }
}
