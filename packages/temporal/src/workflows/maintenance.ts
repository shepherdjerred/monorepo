import { proxyActivities } from "@temporalio/workflow";
import type { MaintenanceActivities } from "#activities/maintenance/maintenance.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const maintenanceRetry = {
  maximumAttempts: 3,
  initialInterval: "30s",
  backoffCoefficient: 2,
  maximumInterval: "5 minutes",
} as const;

const { runKometa, runUvCachePrune, runTrivyDbRefresh } =
  proxyActivities<MaintenanceActivities>({
    taskQueue: TASK_QUEUES.MAINTENANCE,
    heartbeatTimeout: "90 seconds",
    retry: maintenanceRetry,
    startToCloseTimeout: "30 minutes",
  });
const { runBunCacheGc } = proxyActivities<MaintenanceActivities>({
  taskQueue: TASK_QUEUES.MAINTENANCE,
  heartbeatTimeout: "90 seconds",
  retry: maintenanceRetry,
  startToCloseTimeout: "15 minutes",
});

// Heartbeats keep the silent HTTP scan alive while still detecting worker death
// well before the 5-minute start-to-close timeout.
export const turboCacheCleanActivityOptions = {
  retry: maintenanceRetry,
  startToCloseTimeout: "5 minutes",
  heartbeatTimeout: "2 minutes",
} as const;

const { runTurboCacheClean } = proxyActivities<MaintenanceActivities>({
  taskQueue: TASK_QUEUES.MAINTENANCE,
  ...turboCacheCleanActivityOptions,
});

export async function runKometaWorkflow(): Promise<void> {
  await runKometa();
}

export async function runBunCacheGcWorkflow(): Promise<void> {
  await runBunCacheGc();
}

export async function runUvCachePruneWorkflow(): Promise<void> {
  await runUvCachePrune();
}

export async function runTrivyDbRefreshWorkflow(): Promise<void> {
  await runTrivyDbRefresh();
}

export async function runTurboCacheCleanWorkflow(): Promise<void> {
  await runTurboCacheClean();
}
