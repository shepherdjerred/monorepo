import {
  ActivityCancellationType,
  ApplicationFailure,
  proxyActivities,
} from "@temporalio/workflow";
import type {
  LibraryScanFileActivities,
  LibraryScanNetworkActivities,
} from "@shepherdjerred/media/library-scan";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const files = proxyActivities<LibraryScanFileActivities>({
  taskQueue: TASK_QUEUES.MEDIA_FILES,
  scheduleToStartTimeout: "1 minute",
  startToCloseTimeout: "5 minutes",
  scheduleToCloseTimeout: "6 minutes",
  heartbeatTimeout: "2 minutes",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 2, initialInterval: "2 seconds" },
});
const network = proxyActivities<LibraryScanNetworkActivities>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  scheduleToStartTimeout: "5 minutes",
  startToCloseTimeout: "10 minutes",
  heartbeatTimeout: "2 minutes",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 2, initialInterval: "10 seconds" },
});

export async function collectMediaLibraryDiskFilesWorkflow() {
  return await files.collectMediaLibraryDiskFiles();
}

/** Adopts new library files and records deleted ones without a person asking. */
export async function scanMediaLibraryWorkflow() {
  const startedAt = new Date().toISOString();
  const listing = await files.collectMediaLibraryDiskFiles();
  const summary = await network.reconcileMediaLibraryListing({
    files: listing,
    startedAt,
  });
  const [first] = summary.errors;
  if (first !== undefined)
    throw ApplicationFailure.nonRetryable(
      `Library scan had ${String(summary.errors.length)} errors, first: ${first.relativePath}: ${first.message}`,
      "MediaLibraryScanFailure",
    );
  // Names are for the operator's own scan; history keeps the counts.
  return { ...summary, skippedFiles: summary.skippedFiles.length, errors: 0 };
}
