import { ApplicationFailure, proxyActivities } from "@temporalio/workflow";
import type { renovateAutomationActivities } from "#activities/renovate/index.ts";
import type { RenovateDispatchInput } from "#activities/renovate/dispatch.ts";
import type { renovateProposalActivities } from "#activities/renovate/proposal.ts";
import type { renovateVerificationActivities } from "#activities/renovate/native-verification/activity.ts";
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
const { verifyRenovateProposal } = proxyActivities<
  typeof renovateVerificationActivities
>({
  taskQueue: TASK_QUEUES.RENOVATE_VERIFICATION,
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

export async function runRenovateProposalCanary(
  options: { verify?: boolean } = {},
) {
  const input = await loadRenovateProposalCanary();
  if (input === undefined) return { outcome: "no-fresh-ranking" as const };
  const proposal = await proposeRenovateBundle(
    options.verify === true ? { ...input, includePatch: true } : input,
  );
  if (proposal.outcome === "no-proposal") return proposal;
  const { patch, ...prepared } = proposal;
  if (options.verify !== true) return prepared;
  if (patch === undefined)
    throw ApplicationFailure.nonRetryable(
      "The native verifier requires the exact proposal patch.",
    );
  const candidateIds = prepared.result.candidateIds;
  const verification = await verifyRenovateProposal({
    baseSha: prepared.baseSha,
    patch,
    diffSha256: prepared.diffSha256,
    changedFiles: prepared.changedFiles,
    candidateIds,
    candidates: input.candidates.filter(({ id }) => candidateIds.includes(id)),
  });
  return { ...prepared, outcome: "verified" as const, verification };
}
