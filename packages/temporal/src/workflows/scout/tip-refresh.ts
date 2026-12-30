import { WorkflowExecutionAlreadyStartedError } from "@temporalio/common";
import {
  executeChild,
  proxyActivities,
  WorkflowIdReusePolicy,
} from "@temporalio/workflow";
import type { ScoutTipRefreshActivities } from "#activities/scout/tip-refresh.ts";
import {
  newerDataDragonVersion,
  ScoutTipPolicySchema,
  type ScoutTipPolicy,
  type ScoutTipRefreshResult,
  type ScoutTipPatch,
} from "#shared/scout/tip-refresh-contract.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { readScoutTipsPublishedDataDragonVersion, scoutTipPatchNotesAvailable } =
  proxyActivities<ScoutTipRefreshActivities>({
    taskQueue: TASK_QUEUES.SCOUT,
    startToCloseTimeout: "1 minute",
    scheduleToCloseTimeout: "5 minutes",
    retry: { maximumAttempts: 3 },
  });

const { refreshScoutTipsForPatch } = proxyActivities<ScoutTipRefreshActivities>(
  {
    taskQueue: TASK_QUEUES.SCOUT,
    startToCloseTimeout: "80 minutes",
    scheduleToCloseTimeout: "90 minutes",
    heartbeatTimeout: "1 minute",
    // A failed worker or provider request can already have billed usage.
    retry: { maximumAttempts: 1 },
  },
);

export async function runScoutTipRefresh(
  input: ScoutTipPolicy,
): Promise<ScoutTipRefreshResult> {
  const policy = ScoutTipPolicySchema.parse(input);
  if (policy.maxCostUsd === 0) {
    return { outcome: "skipped", reason: "disabled" };
  }

  const dataDragonVersion = await readScoutTipsPublishedDataDragonVersion();
  if (
    !newerDataDragonVersion(dataDragonVersion, policy.afterDataDragonVersion)
  ) {
    return { outcome: "skipped", reason: "version-current" };
  }

  if (!(await scoutTipPatchNotesAvailable(dataDragonVersion))) {
    return { outcome: "skipped", reason: "notes-pending" };
  }

  try {
    return await executeChild(runScoutTipPatch, {
      args: [{ ...policy, dataDragonVersion }],
      workflowId: `scout-tip-refresh-patch/${dataDragonVersion}`,
      // Allow retrying a patch whose previous attempt failed or was terminated
      // (for example by a WorkerShutdown during a deploy) while still rejecting
      // duplicate runs after a completed refresh.
      workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE_FAILED_ONLY,
      workflowExecutionTimeout: "95 minutes",
    });
  } catch (error) {
    if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    return { outcome: "skipped", reason: "already-attempted" };
  }
}

export async function runScoutTipPatch(
  input: ScoutTipPatch,
): Promise<ScoutTipRefreshResult> {
  return await refreshScoutTipsForPatch(input);
}
