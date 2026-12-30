import {
  ActivityCancellationType,
  ApplicationFailure,
  proxyActivities,
} from "@temporalio/workflow";
import type {
  LinkCheckFileActivities,
  LinkCheckNetworkActivities,
} from "@shepherdjerred/media/link-check";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const options = {
  scheduleToStartTimeout: "2 minutes",
  // A tracker may be busy with another search for up to five minutes.
  startToCloseTimeout: "8 minutes",
  heartbeatTimeout: "2 minutes",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 2, initialInterval: "30 seconds" },
} as const;
const network = proxyActivities<LinkCheckNetworkActivities>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  ...options,
});
const files = proxyActivities<LinkCheckFileActivities>({
  taskQueue: TASK_QUEUES.MEDIA_FILES,
  ...options,
});

/** Fails with every broken link by name, so the failure says what to fix. */
export async function checkMediaLinksWorkflow() {
  const results = await Promise.all([
    network.checkMediaNetworkLinks(),
    files.checkMediaLibraryWritable(),
  ]);
  const failures = results.flat();
  if (failures.length > 0)
    throw ApplicationFailure.nonRetryable(
      `Media links are broken: ${failures.map(({ link, message }) => `${link} (${message})`).join("; ")}`,
      "MediaLinkCheckFailure",
    );
  return { ok: true };
}
