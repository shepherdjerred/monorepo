import {
  ApplicationFailure,
  CancellationScope,
  ContinueAsNew,
  continueAsNew,
  isCancellation,
  patched,
  proxyActivities,
  sleep,
} from "@temporalio/workflow";
import type {
  MediaAttemptOperation,
  MediaFileActivities,
  MediaNetworkActivities,
  MediaWorkflowResult,
} from "@shepherdjerred/media/automation";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { HISTORICAL_MEDIA_SCHEDULE_TO_CLOSE_MS } from "#shared/media-activity-budget.ts";
import { upgradeProofPending } from "./overlap.ts";

type AcquisitionWorkflowInput = MediaAttemptOperation & {
  submitted?: boolean;
};

export const network = proxyActivities<MediaNetworkActivities>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  startToCloseTimeout: "5 minutes",
  scheduleToCloseTimeout: HISTORICAL_MEDIA_SCHEDULE_TO_CLOSE_MS,
  heartbeatTimeout: "2 minutes",
  retry: {
    initialInterval: "5 seconds",
    maximumInterval: "1 minute",
    maximumAttempts: 3,
  },
});
export const files = proxyActivities<MediaFileActivities>({
  taskQueue: TASK_QUEUES.MEDIA_FILES,
  startToCloseTimeout: "12 hours",
  scheduleToCloseTimeout: HISTORICAL_MEDIA_SCHEDULE_TO_CLOSE_MS,
  heartbeatTimeout: "1 minute",
  retry: {
    initialInterval: "10 seconds",
    maximumInterval: "1 minute",
    maximumAttempts: 3,
  },
});
export const writes = proxyActivities<
  Pick<
    MediaNetworkActivities,
    "submitMediaTorrent" | "removeMediaTorrent" | "deliverMediaNotification"
  >
>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  startToCloseTimeout: "5 minutes",
  scheduleToCloseTimeout: HISTORICAL_MEDIA_SCHEDULE_TO_CLOSE_MS,
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 1 },
});

export async function finish(
  operationId: string,
  result: MediaWorkflowResult,
): Promise<MediaWorkflowResult> {
  await network.finishMediaOperation({
    operationId,
    status: result.status === "blocked" ? "reconciling" : "completed",
    reason: result.reason ?? null,
  });
  return result;
}
export function reason(value: string | null | undefined): { reason?: string } {
  return value == null ? {} : { reason: value };
}

export async function finishOrAwaitUpgradeProof(
  input: MediaAttemptOperation,
  result: MediaWorkflowResult,
) {
  if (!upgradeProofPending(result.reason))
    return finish(input.operationId, result);
  await sleep("1 minute");
  return continueAsNew<
    (input: AcquisitionWorkflowInput) => Promise<MediaWorkflowResult>
  >({
    ...input,
    submitted: true,
  });
}

function isCorruptFilePlanFailure(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; current != null && depth < 6; depth++) {
    if (
      current instanceof ApplicationFailure &&
      current.nonRetryable === true &&
      current.type === "CorruptFilePlanError"
    ) {
      return true;
    }
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}

/**
 * Records recovery or terminal owner-review state when a Media workflow exits
 * via error. Short-circuits before `patched()` so existing histories for
 * retryable errors or cancellations never emit a new patch marker on replay.
 */
export async function withRecoveryCheckpoint(
  operationId: string,
  work: () => Promise<MediaWorkflowResult>,
): Promise<MediaWorkflowResult> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ContinueAsNew) throw error;
    if (
      isCorruptFilePlanFailure(error) &&
      patched("media-corrupt-file-plan-terminal-v1")
    ) {
      await CancellationScope.nonCancellable(() =>
        network.finishMediaOperation({
          operationId,
          status: "failed",
          reason: "needs_owner_review",
        }),
      );
      return {
        status: "blocked",
        reason: "needs_owner_review",
      };
    }
    await CancellationScope.nonCancellable(() =>
      network.finishMediaOperation({
        operationId,
        status: "reconciling",
        reason: isCancellation(error)
          ? "acquisition_cancelled"
          : "acquisition_failed",
      }),
    );
    throw error;
  }
}
