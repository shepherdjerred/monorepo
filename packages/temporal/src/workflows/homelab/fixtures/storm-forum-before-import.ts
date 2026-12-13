import { proxyActivities } from "@temporalio/workflow";

export async function maintainStormForumWorkflow(): Promise<void> {
  await proxyActivities<{ maintainStormForum: () => Promise<void> }>({
    taskQueue: "storm-forum-prod",
    startToCloseTimeout: "2 minutes",
    heartbeatTimeout: "2 minutes",
    retry: {
      maximumAttempts: 2,
      initialInterval: "10 seconds",
      maximumInterval: "30 seconds",
    },
  }).maintainStormForum();
}
