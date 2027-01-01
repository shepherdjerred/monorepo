import { proxyActivities } from "@temporalio/workflow";
import type {
  IrisBackupActivities,
  IrisBackupReceipt,
} from "#activities/repo/iris-backup.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { runIrisBackup } = proxyActivities<IrisBackupActivities>({
  taskQueue: TASK_QUEUES.REPO_AUTOMATION,
  startToCloseTimeout: "20 minutes",
  heartbeatTimeout: "2 minutes",
  // The host is a Mac that may be restarting, so allow it an hour or so.
  retry: {
    maximumAttempts: 5,
    initialInterval: "2 minutes",
    backoffCoefficient: 3,
    maximumInterval: "30 minutes",
  },
});

/** Copy the encrypted Iris home to SeaweedFS, which is mirrored offsite. */
export async function runIrisBackupWorkflow(): Promise<IrisBackupReceipt> {
  return await runIrisBackup();
}
