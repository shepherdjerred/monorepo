import {
  ActivityCancellationType,
  proxyActivities,
} from "@temporalio/workflow";
import type { LibraryScanFileActivities } from "@shepherdjerred/media/library-scan";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const files = proxyActivities<LibraryScanFileActivities>({
  taskQueue: TASK_QUEUES.MEDIA_FILES,
  scheduleToStartTimeout: "1 minute",
  startToCloseTimeout: "5 minutes",
  scheduleToCloseTimeout: "6 minutes",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 2, initialInterval: "2 seconds" },
});

export async function collectMediaLibraryDiskFilesWorkflow() {
  return await files.collectMediaLibraryDiskFiles();
}
