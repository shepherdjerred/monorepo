import {
  ActivityCancellationType,
  proxyActivities,
} from "@temporalio/workflow";
import type { MovieWatchActivitiesV4 } from "@shepherdjerred/media/movie-lifecycle";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { finishMovieOperationV4 } from "./lifecycle.ts";

const network = proxyActivities<MovieWatchActivitiesV4>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  scheduleToStartTimeout: "30 seconds",
  startToCloseTimeout: "2 minutes",
  scheduleToCloseTimeout: "3 minutes",
  heartbeatTimeout: "30 seconds",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 2, initialInterval: "2 seconds" },
});

export async function observeMoviePlexHintV4Workflow(
  input: Parameters<MovieWatchActivitiesV4["observeMoviePlexHintV4"]>[0],
) {
  const result = await network.observeMoviePlexHintV4(input);
  await finishMovieOperationV4(input.operationId, {
    status: "completed",
    ...(result.status === "observed" ? {} : { reason: result.status }),
  });
  return result;
}
