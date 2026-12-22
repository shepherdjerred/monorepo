import { WOODPECKER_RETENTION_SCHEDULE } from "./woodpecker-retention-schedule.ts";
import { CI_MAINTENANCE_SCHEDULE } from "./maintenance-schedule.ts";
import { CI_WORKSPACE_REAPER_SCHEDULE } from "./workspace-reaper-schedule.ts";
import { CI_EXTENDED_VERIFY_SCHEDULE } from "./extended-verify-schedule.ts";
import { IMAGE_REFRESH_SCHEDULE } from "./image-refresh-schedule.ts";
import { MERGE_SCHEDULE } from "./merge-schedule.ts";
import { CI_BUDGET_AUDIT_SCHEDULE } from "./budget-audit-schedule.ts";

export const CI_SCHEDULES = [
  WOODPECKER_RETENTION_SCHEDULE,
  CI_MAINTENANCE_SCHEDULE,
  CI_WORKSPACE_REAPER_SCHEDULE,
  CI_EXTENDED_VERIFY_SCHEDULE,
  IMAGE_REFRESH_SCHEDULE,
  MERGE_SCHEDULE,
  CI_BUDGET_AUDIT_SCHEDULE,
];
