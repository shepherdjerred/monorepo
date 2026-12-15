// Frozen dispatch tick recorded before monitor and drift observation existed.
// Keep these commands independent of the production Workflow and queue
// constants so replay catches drift.
import { proxyActivities } from "@temporalio/workflow";
import type { DeliveryActivities } from "#activities/delivery/index.ts";

const delivery = proxyActivities<DeliveryActivities>({
  taskQueue: "delivery",
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 1 },
});

const TICK = [
  "qualifyDeliveryBuilds",
  "dispatchPendingDeliveries",
  "dispatchDeliveryWorkerRecoveries",
  "qualifyDeliveryForumBundles",
  "dispatchDeliveryForumBaselines",
  "dispatchDeliveryPlatformRecoveries",
] as const;

export async function deliveryDispatchWorkflow() {
  await Promise.allSettled(TICK.map(async (name) => await delivery[name]()));
}
