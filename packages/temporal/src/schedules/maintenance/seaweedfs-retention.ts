import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { SEAWEEDFS_LIFECYCLE_SCHEDULE } from "#schedules/seaweedfs-lifecycle-schedule.ts";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";

const DELIVERY_ARTIFACT_RETENTION_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "delivery-artifact-retention",
  workflowType: "runDeliveryArtifactRetention",
  args: [{ dryRun: false }],
  timing: {
    kind: "cron",
    expression: "15 5 * * *",
    timezone: "America/Los_Angeles",
  },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  workflowExecutionTimeout: "6 hours",
  memo: "Daily retention of the delivery-artifacts bucket: Delivery decides which archives are still referenced; reports only until the mode flag is delete",
  initialPauseNote:
    "Awaiting 100% candidate traffic for runDeliveryArtifactRetention; stable workers do not register this Workflow",
};

/** The two passes that delete from SeaweedFS, each reporting until its flag. */
export const SEAWEEDFS_RETENTION_SCHEDULES: readonly ScheduleDefinition[] = [
  SEAWEEDFS_LIFECYCLE_SCHEDULE,
  DELIVERY_ARTIFACT_RETENTION_SCHEDULE,
];
