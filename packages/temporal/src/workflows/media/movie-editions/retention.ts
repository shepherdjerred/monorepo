import {
  ActivityCancellationType,
  proxyActivities,
  continueAsNew,
} from "@temporalio/workflow";
import type {
  MovieFileActivitiesV4,
  MovieNetworkActivitiesV4,
} from "@shepherdjerred/media/movie-lifecycle";
import type {
  MediaNetworkActivities,
  MediaWorkflowResult,
} from "@shepherdjerred/media/automation";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { HISTORICAL_MEDIA_SCHEDULE_TO_CLOSE_MS } from "#shared/media-activity-budget.ts";
import { normalizeMovieLifecycleInputV4 } from "./lifecycle.ts";
import {
  protectedRetentionResult,
  runMediaRetentionWorkflow,
} from "#workflows/media/shared/retention-runner.ts";

type Input = Parameters<
  MovieNetworkActivitiesV4["evaluateMovieRetentionV4"]
>[0];
const observe = proxyActivities<
  Pick<MovieNetworkActivitiesV4, "evaluateMovieRetentionV4">
>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  startToCloseTimeout: "45 seconds",
  scheduleToCloseTimeout: HISTORICAL_MEDIA_SCHEDULE_TO_CLOSE_MS,
  retry: { maximumAttempts: 1 },
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
});
const files = proxyActivities<
  Pick<MovieFileActivitiesV4, "quarantineMovieFilesV4" | "purgeMovieFilesV4">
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
    MovieNetworkActivitiesV4,
    "evaluateMovieRetentionV4" | "completeMovieRemovalV4"
  > &
    Pick<MediaNetworkActivities, "finishMediaOperation">
>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  startToCloseTimeout: "5 minutes",
  scheduleToCloseTimeout: HISTORICAL_MEDIA_SCHEDULE_TO_CLOSE_MS,
  retry: {
    initialInterval: "5 seconds",
    maximumInterval: "1 minute",
    maximumAttempts: 3,
  },
});

/** Additive history; normalized Activity bodies exclude outbox-only metadata. */
export async function retainMovieEditionV4Workflow(
  raw: Input,
): Promise<MediaWorkflowResult> {
  const input = normalizeMovieLifecycleInputV4(raw);
  return runMediaRetentionWorkflow({
    operationId: input.operationId,
    evaluate: () => network.evaluateMovieRetentionV4(input),
    observe: () => observe.evaluateMovieRetentionV4(input),
    executeRemoval: async (decision) => {
      const operation = {
        schemaVersion: 4 as const,
        operationId: input.operationId,
        decisionId: decision.decisionId,
        scope: input.scope,
      };
      return decision.status === "purge"
        ? await files.purgeMovieFilesV4(operation)
        : await files.quarantineMovieFilesV4(operation);
    },
    onRemoved: async (decision, stage) => {
      const completion = await network.completeMovieRemovalV4({
        schemaVersion: 4,
        operationId: input.operationId,
        decisionId: decision.decisionId,
        scope: input.scope,
        stage,
      });
      if (completion.status === "obsolete")
        return protectedRetentionResult("obsolete", completion.reason);
      return stage === "purged" ? { status: "completed" } : null;
    },
    finishMediaOperation: network.finishMediaOperation,
    continueWorkflow: () =>
      continueAsNew<typeof retainMovieEditionV4Workflow>(input),
    cancelReason: "movie_retention_cancelled_requires_reconciliation",
    failReason: "movie_retention_failed_requires_reconciliation",
    missingDecisionMessage: "Movie removal requires a retention decision",
    authorityChangedMessage:
      "Movie retention authority changed during file verification",
    refreshFailedReason:
      "movie_retention_refresh_failed_requires_reconciliation",
  });
}
