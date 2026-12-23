import {
  ActivityCancellationType,
  patched,
  proxyActivities,
} from "@temporalio/workflow";
import type { CapacityActivities } from "@shepherdjerred/media/capacity";
import { TASK_QUEUES } from "#shared/task-queues.ts";

/** Histories recorded before #6749 lack this marker and replay the retired
 * mount-observation step. Its Activity no longer exists; only completed
 * legacy runs (retained histories) are expected, so it is typed locally. */
const SIMPLIFIED_CAPACITY_PATCH = "media-capacity-simplified-v1";
const legacyNetwork = proxyActivities<{
  observeMediaCapacityMounts: () => Promise<
    | { status: "observed"; cycle: unknown }
    | { status: "disabled" | "unavailable" }
  >;
}>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  scheduleToStartTimeout: "2 minutes",
  startToCloseTimeout: "45 seconds",
  scheduleToCloseTimeout: "3 minutes",
  heartbeatTimeout: "40 seconds",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 2, initialInterval: "2 seconds" },
});
const legacyFiles = proxyActivities<{
  sampleMediaCapacity: (cycle: unknown) => Promise<unknown>;
}>({
  taskQueue: TASK_QUEUES.MEDIA_FILES,
  scheduleToStartTimeout: "30 seconds",
  startToCloseTimeout: "20 seconds",
  scheduleToCloseTimeout: "55 seconds",
  heartbeatTimeout: "15 seconds",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 2, initialInterval: "2 seconds" },
});
const files = proxyActivities<Pick<CapacityActivities, "sampleMediaCapacity">>({
  taskQueue: TASK_QUEUES.MEDIA_FILES,
  scheduleToStartTimeout: "30 seconds",
  startToCloseTimeout: "20 seconds",
  scheduleToCloseTimeout: "55 seconds",
  heartbeatTimeout: "15 seconds",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 2, initialInterval: "2 seconds" },
});

export async function observeMediaCapacityWorkflow() {
  if (!patched(SIMPLIFIED_CAPACITY_PATCH)) {
    const mounts = await legacyNetwork.observeMediaCapacityMounts();
    return mounts.status === "observed"
      ? await legacyFiles.sampleMediaCapacity(mounts.cycle)
      : mounts;
  }
  return await files.sampleMediaCapacity();
}
