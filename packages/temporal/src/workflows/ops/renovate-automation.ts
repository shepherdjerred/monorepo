import { proxyActivities } from "@temporalio/workflow";
import type { renovateAutomationActivities } from "#activities/renovate/index.ts";
import type { RenovateDispatchInput } from "#activities/renovate/dispatch.ts";
import type { renovateProposalActivities } from "#activities/renovate/proposal.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { refreshRenovateRanking } = proxyActivities<
  Pick<typeof renovateAutomationActivities, "refreshRenovateRanking">
>({
  taskQueue: TASK_QUEUES.REPO_AUTOMATION,
  startToCloseTimeout: "55 minutes",
  heartbeatTimeout: "1 minute",
  retry: { maximumAttempts: 2 },
});
const { dispatchRenovateBundle } = proxyActivities<
  Pick<typeof renovateAutomationActivities, "dispatchRenovateBundle">
>({
  taskQueue: TASK_QUEUES.REPO_AUTOMATION,
  startToCloseTimeout: "55 minutes",
  heartbeatTimeout: "1 minute",
  retry: { maximumAttempts: 1 },
});
const { loadRenovateProposalCanary } = proxyActivities<
  Pick<typeof renovateAutomationActivities, "loadRenovateProposalCanary">
>({
  taskQueue: TASK_QUEUES.REPO_AUTOMATION,
  startToCloseTimeout: "1 minute",
  retry: { maximumAttempts: 2 },
});
const { proposeRenovateBundle } = proxyActivities<
  typeof renovateProposalActivities
>({
  taskQueue: TASK_QUEUES.RENOVATE_PROPOSAL,
  scheduleToCloseTimeout: "1 hour",
  startToCloseTimeout: "55 minutes",
  heartbeatTimeout: "1 minute",
  retry: { maximumAttempts: 1 },
});

export async function runDailyRenovateRanking() {
  return await refreshRenovateRanking();
}

export async function runRenovateBundleDispatch(
  input: RenovateDispatchInput = {},
) {
  return await dispatchRenovateBundle(input);
}

export async function runRenovateProposalCanary() {
  const input = await loadRenovateProposalCanary();
  return input === undefined
    ? { outcome: "no-fresh-ranking" as const }
    : await proposeRenovateBundle(input);
}
