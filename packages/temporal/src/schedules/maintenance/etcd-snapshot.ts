import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";

export const ETCD_SNAPSHOT_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: "etcd-snapshot",
  workflowType: "runEtcdSnapshotWorkflow",
  args: [],
  // Offset from the hour, when Velero's six-hourly backup starts.
  timing: { kind: "interval", every: "6 hours", offset: "40 minutes" },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  // Four 20-minute captures with 13 minutes of backoff, then three 5-minute
  // prunes with 3 minutes of backoff.
  workflowExecutionTimeout: "2 hours",
  memo: "Six-hourly encrypted etcd snapshot to Backblaze, kept for 14 days",
  initialPauseNote:
    "Awaiting 100% candidate traffic for runEtcdSnapshotWorkflow; stable workers do not register this Workflow",
};
