import { ApplicationFailure } from "@temporalio/common";
import {
  trackerClient,
  trackerRejectedContract,
  trackerRunnerActor,
  trackerWritesPaused,
} from "./tracker-client.ts";

export async function cleanupTrackerAttachments() {
  const actor = trackerRunnerActor(
    "Temporal attachment cleanup",
    "TrackerCleanupActivityContextError",
  );
  try {
    const removed = await trackerClient().maintenance.cleanupStaged.mutate(
      { actor },
      { signal: AbortSignal.timeout(30_000) },
    );
    return { status: "completed", removed };
  } catch (error) {
    if (trackerWritesPaused(error)) return { status: "paused", removed: 0 };
    if (trackerRejectedContract(error))
      throw ApplicationFailure.nonRetryable(
        "Tracker rejected the attachment cleanup contract",
        "TrackerCleanupContractError",
      );
    throw error;
  }
}

export const trackerAttachmentActivities = { cleanupTrackerAttachments };
export type TrackerAttachmentActivities = typeof trackerAttachmentActivities;
