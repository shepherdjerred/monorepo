import type { ScheduleDefinition } from "#schedules/schedule-types.ts";
import { BROWSER_FRESHNESS_CHECK_SCHEDULE } from "./browser-freshness.ts";
import { ETCD_SNAPSHOT_SCHEDULE } from "./etcd-snapshot.ts";
import { HUB_RETENTION_PURGE_SCHEDULE } from "./hub-retention.ts";
import { STARLIGHT_KARMA_RECAP_SCHEDULE } from "./starlight-karma-recap.ts";

export const MAINTENANCE_SCHEDULES: readonly ScheduleDefinition[] = [
  HUB_RETENTION_PURGE_SCHEDULE,
  BROWSER_FRESHNESS_CHECK_SCHEDULE,
  ETCD_SNAPSHOT_SCHEDULE,
  STARLIGHT_KARMA_RECAP_SCHEDULE,
];
