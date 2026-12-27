import type { ScheduleDefinition } from "#schedules/schedule-types.ts";
import { AGENTS_DISPATCH_TICK_SCHEDULE } from "./agents-dispatch.ts";
import { BROWSER_FRESHNESS_CHECK_SCHEDULE } from "./browser-freshness.ts";
import { CONTAINER_FAULT_WATCH_SCHEDULE } from "./container-fault-watch.ts";
import { ETCD_SNAPSHOT_SCHEDULE } from "./etcd-snapshot.ts";
import { HUB_RETENTION_PURGE_SCHEDULE } from "./hub-retention.ts";
import { SCHEDULE_RERUNS_SCHEDULE } from "./schedule-reruns.ts";
import { STARLIGHT_KARMA_RECAP_SCHEDULE } from "./starlight-karma-recap.ts";
import { STORM_STAFF_RETENTION_SCHEDULE } from "./storm-staff-retention.ts";

export const MAINTENANCE_SCHEDULES: readonly ScheduleDefinition[] = [
  AGENTS_DISPATCH_TICK_SCHEDULE,
  HUB_RETENTION_PURGE_SCHEDULE,
  BROWSER_FRESHNESS_CHECK_SCHEDULE,
  CONTAINER_FAULT_WATCH_SCHEDULE,
  ETCD_SNAPSHOT_SCHEDULE,
  STARLIGHT_KARMA_RECAP_SCHEDULE,
  SCHEDULE_RERUNS_SCHEDULE,
  STORM_STAFF_RETENTION_SCHEDULE,
];
