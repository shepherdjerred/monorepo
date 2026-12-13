import { proxyActivities } from "@temporalio/workflow";
import type { PlexPresentationActivities } from "@shepherdjerred/media/plex-presentation";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const presentation = proxyActivities<PlexPresentationActivities>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  scheduleToStartTimeout: "2 minutes",
  startToCloseTimeout: "20 minutes",
  scheduleToCloseTimeout: "23 minutes",
  heartbeatTimeout: "4 minutes",
  retry: { maximumAttempts: 1 },
});

export async function compareMediaPlexPresentationWorkflow() {
  return presentation.compareMediaPlexPresentation();
}

export async function syncMediaPlexPresentationWorkflow() {
  return presentation.syncMediaPlexPresentation();
}
