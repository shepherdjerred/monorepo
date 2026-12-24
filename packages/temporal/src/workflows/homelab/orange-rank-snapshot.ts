import { proxyActivities } from "@temporalio/workflow";
import type {
  OrangeMaintenanceActivities,
  OrangeRankSnapshotSummary,
} from "#activities/maintenance/orange/orange.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { triggerOrangeRankSnapshot } =
  proxyActivities<OrangeMaintenanceActivities>({
    taskQueue: TASK_QUEUES.REPO_AUTOMATION,
    startToCloseTimeout: "2 minutes",
    retry: {
      maximumAttempts: 2,
      initialInterval: "15 seconds",
      backoffCoefficient: 2,
      maximumInterval: "1 minute",
    },
  });

export async function runOrangeRankSnapshotWorkflow(): Promise<OrangeRankSnapshotSummary> {
  return await triggerOrangeRankSnapshot();
}
