import { proxyActivities } from "@temporalio/workflow";
import type { backblazeInventoryActivities } from "#activities/infra/backblaze-inventory.ts";
import {
  BACKBLAZE_BUCKET_GROUPS,
  type BackblazeBucketGroup,
} from "#shared/infra/backblaze-inventory.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { collectBackblazeBucket } = proxyActivities<
  typeof backblazeInventoryActivities
>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "2 hours",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 3, initialInterval: "1 minute" },
});

export async function runBackblazeInventory(
  group: BackblazeBucketGroup,
): Promise<void> {
  const results = await Promise.allSettled(
    BACKBLAZE_BUCKET_GROUPS[group].map((bucket) =>
      collectBackblazeBucket(group, bucket),
    ),
  );
  if (results.some((result) => result.status === "rejected")) {
    throw new Error("Backblaze inventory did not complete for every bucket");
  }
}
