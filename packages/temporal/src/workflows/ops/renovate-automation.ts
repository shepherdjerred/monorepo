import {
  ActivityFailure,
  ApplicationFailure,
  isCancellation,
  patched,
  proxyActivities,
} from "@temporalio/workflow";
import type { renovateAutomationActivities } from "#activities/renovate/index.ts";
import type { ReportDeliveryActivities } from "#activities/reports/report-delivery.ts";
import {
  REPORT_DELIVERY_ACTIVITY_RETRY,
  REPORT_DELIVERY_ACTIVITY_START_TO_CLOSE_MS,
} from "#shared/reports/report-delivery-policy.ts";
import type {
  RenovateBundleInput,
  RenovateBundleResult,
} from "#activities/renovate/bundle.ts";
import type { RenovateDispatchInput } from "#activities/renovate/dispatch.ts";
import type { renovateProposalActivities } from "#activities/renovate/proposal.ts";
import type { renovateVerificationActivities } from "#activities/renovate/native-verification/activity.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const {
  refreshRenovateRanking,
  evaluateRenovateCriticalCveAlerts,
  recordRenovateCriticalCveAlertsSent,
} = proxyActivities<
  Pick<
    typeof renovateAutomationActivities,
    | "refreshRenovateRanking"
    | "evaluateRenovateCriticalCveAlerts"
    | "recordRenovateCriticalCveAlertsSent"
  >
>({
  taskQueue: TASK_QUEUES.REPO_AUTOMATION,
  startToCloseTimeout: "55 minutes",
  heartbeatTimeout: "1 minute",
  retry: { maximumAttempts: 2 },
});
const { buildWeeklyRenovateSweepReminder } = proxyActivities<
  Pick<typeof renovateAutomationActivities, "buildWeeklyRenovateSweepReminder">
>({
  taskQueue: TASK_QUEUES.REPO_AUTOMATION,
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 3 },
});
const { deliverActivityReport } = proxyActivities<
  Pick<ReportDeliveryActivities, "deliverActivityReport">
>({
  taskQueue: TASK_QUEUES.REPORTS,
  startToCloseTimeout: REPORT_DELIVERY_ACTIVITY_START_TO_CLOSE_MS,
  retry: REPORT_DELIVERY_ACTIVITY_RETRY,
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
const { prepareIsolatedRenovateDispatch, finishIsolatedRenovateDispatch } =
  proxyActivities<
    Pick<
      typeof renovateAutomationActivities,
      "prepareIsolatedRenovateDispatch" | "finishIsolatedRenovateDispatch"
    >
  >({
    taskQueue: TASK_QUEUES.REPO_AUTOMATION,
    scheduleToCloseTimeout: "6 minutes",
    startToCloseTimeout: "5 minutes",
    heartbeatTimeout: "1 minute",
    retry: { maximumAttempts: 1 },
  });
// Both Activities mark their own failures non-retryable, so these policies
// apply only to a worker shutdown or a missed heartbeat. scheduleToCloseTimeout
// bounds all attempts together, which keeps the schedule's Workflow budget.
//
// A second proposal repeats the model turn, so it gets one retry. A second
// verification observes the Job already running, so it can survive several
// redeploys. The Job's own 45-minute deadline starts with the first attempt.
const { proposeRenovateBundle } = proxyActivities<
  typeof renovateProposalActivities
>({
  taskQueue: TASK_QUEUES.RENOVATE_PROPOSAL,
  scheduleToCloseTimeout: "1 hour",
  startToCloseTimeout: "55 minutes",
  heartbeatTimeout: "1 minute",
  retry: { maximumAttempts: 2, initialInterval: "10 seconds" },
});
const { verifyRenovateProposal } = proxyActivities<
  typeof renovateVerificationActivities
>({
  taskQueue: TASK_QUEUES.RENOVATE_VERIFICATION,
  scheduleToCloseTimeout: "1 hour",
  startToCloseTimeout: "55 minutes",
  heartbeatTimeout: "1 minute",
  retry: {
    maximumAttempts: 5,
    initialInterval: "10 seconds",
    maximumInterval: "1 minute",
  },
});

export async function runDailyRenovateRanking() {
  const result = await refreshRenovateRanking();
  if (patched("renovate-critical-cve-alert-v1")) {
    const startedAt = result.scannedAt;
    const evaluation = await evaluateRenovateCriticalCveAlerts(startedAt);
    if (evaluation.report !== undefined && evaluation.alerts.length > 0) {
      await deliverActivityReport(evaluation.report);
      await recordRenovateCriticalCveAlertsSent(
        evaluation.alerts,
        new Date().toISOString(),
      );
    }
  }
  return result;
}

export async function runWeeklyRenovateSweepReminder() {
  const startedAt = new Date().toISOString();
  const report = await buildWeeklyRenovateSweepReminder(startedAt);
  await deliverActivityReport(report);
  return {
    verdict: report.verdict,
    findings: report.findings.length,
    title: report.title,
  };
}

export async function runRenovateBundleDispatch(
  input: RenovateDispatchInput = {},
) {
  if (!patched("renovate-isolated-dispatch-v1"))
    return await dispatchRenovateBundle(input);
  const admission = await prepareIsolatedRenovateDispatch(input);
  if (admission.outcome !== "ready") return admission;

  const first = await makeVerifiedAttempt(admission.input);
  const firstId = first.result.candidateIds[0];
  if (firstId === undefined || first.outcome !== "verification-failed")
    return await finishIsolatedRenovateDispatch(input, {
      result: first.result,
      ...(first.outcome === "verified" ? { verified: first.verified } : {}),
    });

  const retry = await makeVerifiedAttempt({
    ...admission.input,
    candidates: admission.input.candidates.filter(({ id }) => id === firstId),
  });
  return await finishIsolatedRenovateDispatch(input, {
    result: combineAttempts(first.result, retry.result),
    ...(retry.outcome === "verified" ? { verified: retry.verified } : {}),
  });
}

type ProposedBundle = Extract<
  Awaited<ReturnType<typeof proposeRenovateBundle>>,
  { outcome: "prepared" }
>;

function verificationInput(
  input: RenovateBundleInput,
  { baseSha, diffSha256, changedFiles, result }: Omit<ProposedBundle, "patch">,
  patch: ProposedBundle["patch"],
) {
  if (patch === undefined)
    throw ApplicationFailure.nonRetryable(
      "The native verifier requires the exact proposal patch.",
    );
  const candidateIds = result.candidateIds;
  const byId = new Map(
    input.candidates.map((candidate) => [candidate.id, candidate]),
  );
  const candidates = candidateIds.map((id) => {
    const candidate = byId.get(id);
    if (candidate === undefined)
      throw ApplicationFailure.nonRetryable(
        "Renovate proposed a candidate outside the admitted set.",
      );
    return candidate;
  });
  return { baseSha, patch, diffSha256, changedFiles, candidateIds, candidates };
}

async function makeVerifiedAttempt(input: RenovateBundleInput) {
  const proposal = await proposeRenovateBundle({
    ...input,
    includePatch: true,
  });
  if (proposal.outcome === "no-proposal")
    return { outcome: "no-proposal" as const, result: proposal.result };

  const request = verificationInput(input, proposal, proposal.patch);
  try {
    const receipt = await verifyRenovateProposal(request);
    return {
      outcome: "verified" as const,
      result: proposal.result,
      verified: {
        baseSha: request.baseSha,
        diffSha256: request.diffSha256,
        patch: request.patch,
        changedFiles: request.changedFiles,
        pins: proposal.pins,
        receipt,
      },
    };
  } catch (error: unknown) {
    if (isCancellation(error) || !(error instanceof ActivityFailure))
      throw error;
    if (request.candidateIds.length > 1)
      return {
        outcome: "verification-failed" as const,
        result: proposal.result,
      };
    return {
      outcome: "no-proposal" as const,
      result: {
        ...proposal.result,
        candidateIds: [],
        dispositions: [
          ...proposal.result.dispositions,
          ...request.candidateIds.map((id) => ({
            id,
            status: "failed" as const,
            reason:
              "Native verification failed. Inspect the Renovate verification Activity.",
          })),
        ],
      },
    };
  }
}

function combineAttempts(
  first: RenovateBundleResult,
  retry: RenovateBundleResult,
): RenovateBundleResult {
  return {
    ...retry,
    attemptedCandidateIds: [
      ...new Set([
        ...first.attemptedCandidateIds,
        ...retry.attemptedCandidateIds,
      ]),
    ],
    dispositions: [...first.dispositions, ...retry.dispositions],
  };
}

export async function runRenovateProposalCanary(
  options: { verify?: boolean; candidateId?: string } = {},
) {
  const input =
    options.candidateId === undefined
      ? await loadRenovateProposalCanary()
      : await loadRenovateProposalCanary(options.candidateId);
  if (input === undefined) return { outcome: "no-fresh-ranking" as const };
  const proposal = await proposeRenovateBundle(
    options.verify === true ? { ...input, includePatch: true } : input,
  );
  if (proposal.outcome === "no-proposal") return proposal;
  const { patch, ...prepared } = proposal;
  if (options.verify !== true) return prepared;
  const verification = await verifyRenovateProposal(
    verificationInput(input, prepared, patch),
  );
  return { ...prepared, outcome: "verified" as const, verification };
}
