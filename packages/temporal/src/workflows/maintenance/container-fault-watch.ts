import { proxyActivities } from "@temporalio/workflow";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { reportContainerFaults } = proxyActivities<{
  reportContainerFaults: () => Promise<{ reported: number }>;
}>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "1 minute",
  retry: { maximumAttempts: 3, initialInterval: "10 seconds" },
});

/** Reports first-party containers that died without reporting it themselves. */
export async function runContainerFaultWatch(): Promise<{ reported: number }> {
  return await reportContainerFaults();
}
