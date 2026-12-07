import { proxyActivities } from "@temporalio/workflow";
import type { ExternalAccountActivities } from "#activities/agent/external-accounts.ts";
import type { ExternalAccountSnapshot } from "#shared/billing/external-account-monitoring.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { reconcileExternalAccounts } =
  proxyActivities<ExternalAccountActivities>({
    taskQueue: TASK_QUEUES.BILLING,
    startToCloseTimeout: "2 minutes",
    retry: {
      maximumAttempts: 3,
      initialInterval: "30 seconds",
      backoffCoefficient: 2,
      maximumInterval: "2 minutes",
    },
  });

export async function runExternalAccountMonitoring(): Promise<ExternalAccountSnapshot> {
  return await reconcileExternalAccounts();
}
