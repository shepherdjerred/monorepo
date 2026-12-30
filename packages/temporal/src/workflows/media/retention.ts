import {
  ActivityCancellationType,
  proxyActivities,
  continueAsNew,
} from "@temporalio/workflow";
import type {
  MediaFileActivities,
  MediaNetworkActivities,
  MediaOperation,
  MediaWorkflowResult,
} from "@shepherdjerred/media/automation";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { HISTORICAL_MEDIA_SCHEDULE_TO_CLOSE_MS } from "#shared/media-activity-budget.ts";
import { runMediaRetentionWorkflow } from "./shared/retention-runner.ts";

const observe = proxyActivities<
  Pick<MediaNetworkActivities, "evaluateMediaRetention">
>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  startToCloseTimeout: "45 seconds",
  scheduleToCloseTimeout: HISTORICAL_MEDIA_SCHEDULE_TO_CLOSE_MS,
  retry: { maximumAttempts: 1 },
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
});
const files = proxyActivities<
  Pick<MediaFileActivities, "quarantineMediaFiles" | "purgeMediaFiles">
>({
  taskQueue: TASK_QUEUES.MEDIA_FILES,
  startToCloseTimeout: "12 hours",
  scheduleToCloseTimeout: HISTORICAL_MEDIA_SCHEDULE_TO_CLOSE_MS,
  heartbeatTimeout: "1 minute",
  retry: { maximumAttempts: 1 },
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
});
const network = proxyActivities<
  Pick<
    MediaNetworkActivities,
    "evaluateMediaRetention" | "finishMediaOperation"
  >
>({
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

export async function retainMediaWorkflow(
  input: MediaOperation,
): Promise<MediaWorkflowResult> {
  return runMediaRetentionWorkflow({
    operationId: input.operationId,
    evaluate: () => network.evaluateMediaRetention(input),
    observe: () => observe.evaluateMediaRetention(input),
    executeRemoval: async (decision) => {
      const operation = {
        operationId: input.operationId,
        decisionId: decision.decisionId,
      };
      return decision.status === "purge"
        ? await files.purgeMediaFiles(operation)
        : await files.quarantineMediaFiles(operation);
    },
    onRemoved: (_decision, stage) =>
      Promise.resolve(stage === "purged" ? { status: "completed" } : null),
    finishMediaOperation: network.finishMediaOperation,
    continueWorkflow: () => continueAsNew<typeof retainMediaWorkflow>(input),
    cancelReason: "retention_cancelled_requires_reconciliation",
    failReason: "retention_failed_requires_reconciliation",
    missingDecisionMessage: "Removal requires a retention decision",
    authorityChangedMessage:
      "Retention authority changed during file verification",
    refreshFailedReason: "retention_refresh_failed_requires_reconciliation",
  });
}
