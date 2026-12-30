import {
  ActivityCancellationType,
  ApplicationFailure,
  proxyActivities,
} from "@temporalio/workflow";
import type {
  LegacyHandoverActivities,
  LegacyHandoverInput,
} from "@shepherdjerred/media/legacy-handover";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const network = proxyActivities<LegacyHandoverActivities>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  scheduleToStartTimeout: "2 minutes",
  startToCloseTimeout: "5 minutes",
  heartbeatTimeout: "2 minutes",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 2, initialInterval: "10 seconds" },
});

/** One pass over Sonarr and Radarr. A title that failed fails the run. */
export async function handOverLegacyTitlesWorkflow(input: LegacyHandoverInput) {
  const report = await network.handOverLegacyTitles(input);
  const [first] = report.errors;
  if (first !== undefined)
    throw ApplicationFailure.nonRetryable(
      `Handover had ${String(report.errors.length)} errors, first: ${first.id}: ${first.message}`,
      "MediaLegacyHandoverFailure",
      report,
    );
  return report;
}
