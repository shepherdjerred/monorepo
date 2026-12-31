import { ScheduleOverlapPolicy } from "@temporalio/client";
import type { BackblazeBucketGroup } from "#shared/infra/backblaze-inventory.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";
import { AGENTS_DISPATCH_TICK_SCHEDULE } from "./agents-dispatch.ts";
import { BROWSER_FRESHNESS_CHECK_SCHEDULE } from "./browser-freshness.ts";
import { CONTAINER_FAULT_WATCH_SCHEDULE } from "./container-fault-watch.ts";
import { ETCD_SNAPSHOT_SCHEDULE } from "./etcd-snapshot.ts";
import { HUB_RETENTION_PURGE_SCHEDULE } from "./hub-retention.ts";
import { IRIS_BACKUP_SCHEDULE } from "./iris-backup.ts";
import { SCHEDULE_RERUNS_SCHEDULE } from "./schedule-reruns.ts";
import { STARLIGHT_KARMA_RECAP_SCHEDULE } from "./starlight-karma-recap.ts";
import { STORM_STAFF_RETENTION_SCHEDULE } from "./storm-staff-retention.ts";

function inventorySchedule(
  group: BackblazeBucketGroup,
  expression: string,
): ScheduleDefinition {
  return {
    namespace: "prod",
    id: `backblaze-inventory-${group}`,
    workflowType: "runBackblazeInventory",
    args: [group],
    timing: { kind: "cron", expression, timezone: "UTC" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "7 hours",
    memo: `Collect completed Backblaze B2 file versions for ${group} buckets`,
  };
}

const BACKBLAZE_INVENTORY_SCHEDULES = [
  inventorySchedule("large", "43 11 * * *"),
  inventorySchedule("small", "43 */6 * * *"),
] as const;

export const MAINTENANCE_SCHEDULES: readonly ScheduleDefinition[] = [
  ...BACKBLAZE_INVENTORY_SCHEDULES,
  AGENTS_DISPATCH_TICK_SCHEDULE,
  HUB_RETENTION_PURGE_SCHEDULE,
  BROWSER_FRESHNESS_CHECK_SCHEDULE,
  CONTAINER_FAULT_WATCH_SCHEDULE,
  ETCD_SNAPSHOT_SCHEDULE,
  IRIS_BACKUP_SCHEDULE,
  STARLIGHT_KARMA_RECAP_SCHEDULE,
  SCHEDULE_RERUNS_SCHEDULE,
  STORM_STAFF_RETENTION_SCHEDULE,
];
