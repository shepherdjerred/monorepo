import {
  ApplicationFailure,
  isCancellation,
  proxyActivities,
  sleep,
} from "@temporalio/workflow";
import type { DeliveryArtifactRetentionActivities } from "#activities/maintenance/delivery-artifact-retention/activities.ts";
import {
  ArtifactRetentionInputSchema,
  type ArtifactRetentionInput,
  type ArtifactRetentionPlan,
  type ArtifactRetentionReport,
  type DeleteBatchResult,
} from "#shared/delivery-artifact-retention/types.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

/** Small enough that references are re-read moments before each delete. */
const BATCH_SIZE = 25;

/**
 * Longer than Delivery's longest request transaction (25 seconds with its
 * wait). A request that still saw an archive as retained has then committed,
 * so the recheck before the first delete sees what it selected.
 */
const REQUEST_SETTLE = "1 minute";

const {
  planDeliveryArtifactRetention,
  publishDeliveryArtifactRetentionReport,
} = proxyActivities<DeliveryArtifactRetentionActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "10 minutes",
  heartbeatTimeout: "2 minutes",
  retry: {
    maximumAttempts: 3,
    initialInterval: "30 seconds",
    maximumInterval: "2 minutes",
  },
});

// Never retried: a lost answer leaves an unknown number of deletes, so the run
// ends and tomorrow's plan starts from a new listing.
const { deleteDeliveryArtifactBatch } =
  proxyActivities<DeliveryArtifactRetentionActivities>({
    taskQueue: TASK_QUEUES.INFRA,
    startToCloseTimeout: "5 minutes",
    heartbeatTimeout: "2 minutes",
    retry: { maximumAttempts: 1 },
  });

/** The innermost cause: an ActivityFailure's own message says nothing useful. */
function failureMessage(error: unknown): string {
  let current: unknown = error;
  while (current instanceof Error && current.cause instanceof Error)
    current = current.cause;
  return current instanceof Error ? current.message : String(current);
}

async function deleteBatch(
  batch: ArtifactRetentionPlan["selected"],
): Promise<DeleteBatchResult> {
  try {
    return await deleteDeliveryArtifactBatch(batch);
  } catch (error: unknown) {
    if (isCancellation(error)) throw error;
    return {
      objects: 0,
      bytes: 0,
      stopped: {
        reason: `a delete batch failed: ${failureMessage(error)}`,
        failed: true,
      },
    };
  }
}

/**
 * Daily retention for the `delivery-artifacts` bucket, which nothing else
 * reaps. Delivery decides which archives are still referenced (A6); this only
 * lists, asks, and deletes what Delivery confirms twice. It deletes only when
 * the `delivery-artifact-retention-mode` flag is `delete` and `dryRun` is not
 * set; otherwise it reports what it would delete.
 */
export async function runDeliveryArtifactRetention(
  rawInput: ArtifactRetentionInput = {},
): Promise<ArtifactRetentionReport> {
  const { dryRun } = ArtifactRetentionInputSchema.parse(rawInput);
  const startedAt = new Date().toISOString();
  const { selected, ...plan } = await planDeliveryArtifactRetention({ dryRun });
  const report: ArtifactRetentionReport = {
    ...plan,
    dryRun,
    startedAt,
    selected: {
      objects: selected.length,
      bytes: selected.reduce((total, { size }) => total + size, 0),
    },
    deleted: { objects: 0, bytes: 0 },
  };
  if (plan.blocked.length > 0)
    report.failure = `Delivery refused the inventory: ${plan.blocked.join("; ")}`;
  else if (plan.mode === "delete" && selected.length > 0) {
    await sleep(REQUEST_SETTLE);
    for (let at = 0; at < selected.length; at += BATCH_SIZE) {
      const result = await deleteBatch(selected.slice(at, at + BATCH_SIZE));
      report.deleted.objects += result.objects;
      report.deleted.bytes += result.bytes;
      if (result.stopped === undefined) continue;
      report.stopReason = result.stopped.reason;
      if (result.stopped.failed) report.failure = result.stopped.reason;
      break;
    }
  }
  await publishDeliveryArtifactRetentionReport(report);
  if (report.failure !== undefined)
    throw ApplicationFailure.nonRetryable(
      report.failure,
      "DeliveryArtifactRetentionFailed",
      report,
    );
  return report;
}
