import {
  ActivityCancellationType,
  proxyActivities,
  isCancellation,
} from "@temporalio/workflow";
import type {
  MediaHandoffFileActivities,
  MediaHandoffNetworkActivities,
  MediaHandoffOperation,
  MediaNetworkActivities,
} from "@shepherdjerred/media/automation";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { HISTORICAL_MEDIA_SCHEDULE_TO_CLOSE_MS } from "#shared/media-activity-budget.ts";
import { runNativeRecoveryReview } from "./shared/native-refresh.ts";

const network = proxyActivities<
  MediaHandoffNetworkActivities &
    Pick<MediaNetworkActivities, "finishMediaOperation">
>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  startToCloseTimeout: "2 minutes",
  scheduleToCloseTimeout: HISTORICAL_MEDIA_SCHEDULE_TO_CLOSE_MS,
  retry: { maximumAttempts: 2, initialInterval: "5 seconds" },
});
const files = proxyActivities<MediaHandoffFileActivities>({
  taskQueue: TASK_QUEUES.MEDIA_FILES,
  startToCloseTimeout: "12 hours",
  scheduleToCloseTimeout: HISTORICAL_MEDIA_SCHEDULE_TO_CLOSE_MS,
  heartbeatTimeout: "1 minute",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 2, initialInterval: "5 seconds" },
});

async function runHandoff(
  input: MediaHandoffOperation,
  apply: boolean,
): Promise<void> {
  await runNativeRecoveryReview({
    operationId: input.operationId,
    applying: apply,
    skipPriorCheck: true,
    failureReason: (error) =>
      isCancellation(error)
        ? "handoff_cancelled_requires_review"
        : "handoff_evidence_requires_review",
    getState: () => network.mediaHandoffState(input),
    runFiles: () =>
      apply
        ? files.applyMediaHandoffFiles(input)
        : files.prepareMediaHandoffFiles(input),
    observe: () => network.observeMediaHandoff(input),
    finishMediaOperation: network.finishMediaOperation,
  });
}

export async function prepareMediaHandoffWorkflow(
  input: MediaHandoffOperation,
): Promise<void> {
  await runHandoff(input, false);
}
export async function applyMediaHandoffWorkflow(
  input: MediaHandoffOperation,
): Promise<void> {
  await runHandoff(input, true);
}
