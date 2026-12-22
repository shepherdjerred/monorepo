// Frozen dispatch tick recorded immediately before housekeeping was split out
// into deliveryHousekeepingWorkflow (with qualified-reference reconciliation,
// accepted-selection observations, auto-retire, and settled-Job reaping inline).
import { patched, proxyActivities } from "@temporalio/workflow";
import type { DeliveryActivities } from "#activities/delivery/index.ts";
import type { PlatformDeliveryActivities } from "#activities/delivery/platform/index.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { DELIVERY_JOB_REAPER_PATCH } from "#workflows/delivery/job-reaper.ts";

const delivery = proxyActivities<DeliveryActivities>({
  taskQueue: TASK_QUEUES.DELIVERY,
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 1 },
});

const platform = proxyActivities<PlatformDeliveryActivities>({
  taskQueue: TASK_QUEUES.DELIVERY_PLATFORM,
  scheduleToStartTimeout: "15 seconds",
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 1 },
});

export async function deliveryDispatchWorkflow() {
  const [qualified, dispatched] = await Promise.allSettled([
    delivery.qualifyDeliveryBuilds(),
    delivery.dispatchPendingDeliveries(),
    delivery.dispatchDeliveryWorkerRecoveries(),
    delivery.qualifyDeliveryForumBundles(),
    delivery.dispatchDeliveryForumBaselines(),
    delivery.dispatchDeliveryPlatformRecoveries(),
  ]);
  if (
    patched("delivery-qualified-reference-reconciliation-v1") &&
    qualified.status === "fulfilled"
  ) {
    await Promise.allSettled([delivery.reconcileQualifiedReferences()]);
  }
  await Promise.allSettled([
    delivery.observeDeliveryMonitors(),
    delivery.observeDeliveryDrift(),
    delivery.removeDeliveryTargets(),
  ]);
  await delivery.retireDrainedWorkerHosts();
  if (patched(DELIVERY_JOB_REAPER_PATCH)) {
    await Promise.allSettled([
      delivery.reapSettledDeliveryWorkerJobs(),
      platform.reapSettledDeliveryPlatformJobs(),
    ]);
  }
  if (dispatched.status === "fulfilled") return dispatched.value;
  throw dispatched.reason;
}
