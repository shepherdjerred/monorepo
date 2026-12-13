import { ApplicationFailure, proxyActivities } from "@temporalio/workflow";
import { TASK_QUEUES } from "#shared/task-queues.ts";

/**
 * Activities of Delivery's retired off-cluster replication and cold-start
 * snapshot. Velero's scheduled backups are the only backup now, and no worker
 * serves these; only histories recorded before their removal schedule them,
 * so replay of those histories keeps the same commands.
 */
type RetiredReplica = {
  backupBucket: string;
  backupObjectKey: string;
  sha256: string;
};
type RetiredPendingReplication = {
  artifacts: {
    artifactId: string;
    buildId: string;
    serviceId: string;
    uri: string;
    digest: string;
  }[];
};
type RetiredBackupActivities = {
  writeDeliveryColdStart: (write: unknown) => Promise<unknown>;
  replicateDeliveryObject: (input: {
    sourceBucket: string;
    sourceKey: string;
    expectedSha256: string;
  }) => Promise<RetiredReplica>;
};
type RetiredDeliveryActivities = {
  listDeliveryReplications: () => Promise<RetiredPendingReplication>;
  recordDeliveryReplication: (input: unknown) => Promise<void>;
  recordDeliveryColdStart: (
    deploymentId: string,
    receipt: unknown,
  ) => Promise<void>;
};
/** The retired backup worker's queue, as recorded histories name it. */
const RETIRED_BACKUP_QUEUE = "backup";
const retiredMetadata = proxyActivities<RetiredDeliveryActivities>({
  taskQueue: TASK_QUEUES.DELIVERY,
  startToCloseTimeout: "2 minutes",
  retry: {
    initialInterval: "5 seconds",
    maximumInterval: "30 seconds",
  },
});
const retiredQualification = proxyActivities<RetiredDeliveryActivities>({
  taskQueue: TASK_QUEUES.DELIVERY,
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 1 },
});
const retiredBoundedColdStart = proxyActivities<RetiredBackupActivities>({
  taskQueue: RETIRED_BACKUP_QUEUE,
  scheduleToCloseTimeout: "10 minutes",
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 5, initialInterval: "10 seconds" },
});
const retiredColdStart = proxyActivities<RetiredBackupActivities>({
  taskQueue: RETIRED_BACKUP_QUEUE,
  startToCloseTimeout: "2 minutes",
  retry: { initialInterval: "10 seconds", maximumInterval: "10 minutes" },
});
const retiredReplication = proxyActivities<RetiredBackupActivities>({
  taskQueue: RETIRED_BACKUP_QUEUE,
  scheduleToStartTimeout: "1 minute",
  scheduleToCloseTimeout: "3 minutes",
  startToCloseTimeout: "3 minutes",
  heartbeatTimeout: "1 minute",
  retry: { maximumAttempts: 1 },
});

/** Artifacts a recorded replication tick replicated; the rest waited. */
const REPLICATIONS_PER_DISPATCH = 10;

function replicatedStoreObject(uri: string): { bucket: string; key: string } {
  const match = /^s3:\/\/([^/]+)\/(.+)$/u.exec(uri);
  const bucket = match?.[1];
  const key = match?.[2];
  if (bucket === undefined || key === undefined)
    throw ApplicationFailure.nonRetryable(
      `Artifact awaiting replication is not an s3 object: ${uri}`,
      "DeliveryReplicationUri",
    );
  return { bucket, key };
}

function hexSha256(digest: string): string {
  if (!digest.startsWith("sha256:"))
    throw ApplicationFailure.nonRetryable(
      `Artifact awaiting replication has a non-sha256 digest: ${digest}`,
      "DeliveryReplicationDigest",
    );
  return digest.slice("sha256:".length);
}

async function replicateArtifact(
  artifact: RetiredPendingReplication["artifacts"][number],
): Promise<void> {
  const { bucket, key } = replicatedStoreObject(artifact.uri);
  const replica = await retiredReplication.replicateDeliveryObject({
    sourceBucket: bucket,
    sourceKey: key,
    expectedSha256: hexSha256(artifact.digest),
  });
  await retiredQualification.recordDeliveryReplication({
    artifactId: artifact.artifactId,
    replication: {
      store: "r2",
      bucket: replica.backupBucket,
      key: replica.backupObjectKey,
      digest: `sha256:${replica.sha256}`,
      replicatedAt: new Date().toISOString(),
    },
  });
}

/**
 * Retained only for histories recorded with the replication marker. One
 * artifact's failure never stopped the others; every failure is returned.
 */
export async function replicatePendingArtifacts(): Promise<unknown[]> {
  let pending: RetiredPendingReplication;
  try {
    pending = await retiredQualification.listDeliveryReplications();
  } catch (error: unknown) {
    return [error];
  }
  const outcomes = await Promise.allSettled(
    pending.artifacts
      .slice(0, REPLICATIONS_PER_DISPATCH)
      .map((artifact) => replicateArtifact(artifact)),
  );
  const failures: unknown[] = [];
  for (const outcome of outcomes)
    if (outcome.status === "rejected") failures.push(outcome.reason);
  return failures;
}

export async function replayDeliveryColdStart(
  deploymentId: string,
  recorded: unknown,
  retryUntilWritten: boolean,
): Promise<void> {
  const writer = retryUntilWritten ? retiredColdStart : retiredBoundedColdStart;
  await retiredMetadata.recordDeliveryColdStart(
    deploymentId,
    await writer.writeDeliveryColdStart(recorded),
  );
}
