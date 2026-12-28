import { proxyActivities } from "@temporalio/workflow";
import type { backblazeInventoryActivities } from "#activities/infra/backblaze-inventory.ts";
import {
  BACKBLAZE_BUCKET_GROUPS,
  type BackblazeBucketGroup,
} from "#shared/infra/backblaze-inventory.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { collectBackblazeBucketBatch } = proxyActivities<
  typeof backblazeInventoryActivities
>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "25 seconds",
  heartbeatTimeout: "23 seconds",
  retry: { maximumAttempts: 3, initialInterval: "1 minute" },
});

async function collectBucket(group: BackblazeBucketGroup, bucket: string) {
  let checkpoint = await collectBackblazeBucketBatch(group, bucket);
  while (checkpoint !== null) {
    checkpoint = await collectBackblazeBucketBatch(group, bucket, checkpoint);
  }
}

export async function runBackblazeInventory(
  group: BackblazeBucketGroup,
): Promise<void> {
  const results = await Promise.allSettled(
    BACKBLAZE_BUCKET_GROUPS[group].map((bucket) =>
      collectBucket(group, bucket),
    ),
  );
  if (results.some((result) => result.status === "rejected")) {
    throw new Error("Backblaze inventory did not complete for every bucket");
  }
}
