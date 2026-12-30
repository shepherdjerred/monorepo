import { proxyActivities } from "@temporalio/workflow";
import type {
  EtcdSnapshotActivities,
  EtcdSnapshotReceipt,
} from "#activities/infra/etcd-snapshot/activity.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { captureEtcdSnapshot } = proxyActivities<EtcdSnapshotActivities>({
  taskQueue: TASK_QUEUES.ETCD_BACKUP,
  startToCloseTimeout: "20 minutes",
  heartbeatTimeout: "2 minutes",
  retry: {
    maximumAttempts: 4,
    initialInterval: "1 minute",
    backoffCoefficient: 3,
    maximumInterval: "10 minutes",
  },
});

const { pruneEtcdSnapshots } = proxyActivities<EtcdSnapshotActivities>({
  taskQueue: TASK_QUEUES.ETCD_BACKUP,
  startToCloseTimeout: "5 minutes",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 3, initialInterval: "1 minute" },
});

/**
 * Store a verified, encrypted etcd snapshot offsite, then expire old ones.
 * Nothing is deleted unless this run stored a new snapshot first.
 */
export async function runEtcdSnapshotWorkflow(): Promise<
  EtcdSnapshotReceipt & { readonly expired: readonly string[] }
> {
  const receipt = await captureEtcdSnapshot();
  const expired = await pruneEtcdSnapshots();
  return { ...receipt, expired };
}
