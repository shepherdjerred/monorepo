import { continueAsNew, proxyActivities, sleep } from "@temporalio/workflow";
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
