import { Context } from "@temporalio/activity";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import { createActivityObservability } from "#activities/activity-observability.ts";
import { createSeaweedfsClient } from "#activities/maintenance/seaweedfs-lifecycle/client.ts";
import { deliveryArtifactRetentionConfig } from "#config/delivery-artifact-retention.ts";
import * as metrics from "#observability/retention/metrics-delivery-artifact-retention.ts";
import type {
  ArtifactRetentionPlan,
  ArtifactRetentionReport,
  DeleteBatchResult,
  ListedArchive,
} from "#shared/delivery-artifact-retention/types.ts";
import { retentionEvaluator, retentionStore } from "./client.ts";
import {
  deleteRetentionBatch,
  planRetention,
  type RetentionDependencies,
} from "./core.ts";

const { jsonLog } = createActivityObservability(
  "delivery-artifact-retention",
  "deliveryArtifactRetention",
);

function withDependencies<Result>(
  stage: string,
  operation: (dependencies: RetentionDependencies) => Promise<Result>,
): Promise<Result> {
  return withActivityHeartbeat(
    Context.current(),
    ({ signal }) =>
      operation({
        store: retentionStore(createSeaweedfsClient()),
        evaluate: retentionEvaluator(),
        policy: deliveryArtifactRetentionConfig,
        signal,
      }),
    { stage },
  );
}

export type DeliveryArtifactRetentionActivities =
  typeof deliveryArtifactRetentionActivities;

export const deliveryArtifactRetentionActivities = {
  /** Reads the bucket, Delivery and the flags; changes nothing. */
  async planDeliveryArtifactRetention(input: {
    dryRun: boolean;
  }): Promise<ArtifactRetentionPlan> {
    const plan = await withDependencies("plan", (dependencies) =>
      planRetention(input.dryRun, dependencies),
    );
    jsonLog(
      plan.blocked.length === 0 ? "info" : "error",
      "Delivery artifact retention plan",
      { ...plan, selected: plan.selected.map(({ key, size }) => [key, size]) },
    );
    return plan;
  },

  /** Re-checks one batch, then deletes all of it or none of it. */
  async deleteDeliveryArtifactBatch(
    batch: ListedArchive[],
  ): Promise<DeleteBatchResult> {
    const result = await withDependencies("delete", (dependencies) =>
      deleteRetentionBatch(batch, dependencies),
    );
    metrics.deliveryArtifactRetentionDeletedObjects.inc(result.objects);
    metrics.deliveryArtifactRetentionDeletedBytes.inc(result.bytes);
    jsonLog(
      result.stopped?.failed === true ? "error" : "info",
      "Delivery artifact retention batch",
      { ...result, keys: batch.map(({ key }) => key) },
    );
    return result;
  },

  /** Exports the run's gauges and logs its report as structured JSON. */
  publishDeliveryArtifactRetentionReport(
    report: ArtifactRetentionReport,
  ): Promise<void> {
    metrics.publishRetentionGauges(report);
    jsonLog(
      report.failure === undefined ? "info" : "error",
      "Delivery artifact retention report",
      { report },
    );
    return Promise.resolve();
  },
};
