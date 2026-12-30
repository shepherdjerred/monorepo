import { proxyActivities } from "@temporalio/workflow";
import type { deliverSupportGitHubReply } from "#activities/support/github-delivery.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const delivery = proxyActivities<{
  deliverSupportGitHubReply: typeof deliverSupportGitHubReply;
}>({
  taskQueue: TASK_QUEUES.SUPPORT_GITHUB,
  startToCloseTimeout: "40 seconds",
  scheduleToCloseTimeout: "1 minute",
  retry: { maximumAttempts: 1 },
});

export async function dispatchSupportGitHubReply() {
  return delivery.deliverSupportGitHubReply();
}
