import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  PROMOTION_SWEEP_HOURS,
  REDDIT_OUTREACH_INTERVAL_MS,
} from "#shared/promotion/cadence.ts";
import { PROMOTION_TIMEZONE } from "#shared/promotion/execution-health.ts";
import {
  STORM_SEASONAL_SCHEDULE_ID,
  STORM_SEASONAL_TIME_ZONE,
} from "#shared/storm-seasonal-calendar.ts";
import { schedulesInNamespace } from "./schedule-types.ts";

export const MINECRAFT_SCHEDULES = schedulesInNamespace("prod", [
  {
    id: STORM_SEASONAL_SCHEDULE_ID,
    workflowType: "stormSeasonalCalendar",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 10 * * *",
      timezone: STORM_SEASONAL_TIME_ZONE,
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "1 hour",
    workflowExecutionTimeout: "30 minutes",
    memo: "Publish due seasonal event notices to Discord, XenForo, and The Storm",
    retiredPauseNotes: [
      "Awaiting 100% candidate traffic for stormSeasonalCalendar, the seasonal forum worker, and the verified Discord destination",
    ],
  },
  {
    id: "the-storm-weekly-news",
    workflowType: "scanStormWeeklyNews",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 9 * * TUE",
      timezone: PROMOTION_TIMEZONE,
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "1 hour",
    workflowExecutionTimeout: "3 days",
    memo: "Review eight days of monorepo commits for private Storm player news drafts",
    retiredPauseNotes: [
      "Awaiting production Storm news scan and approval acceptance",
    ],
  },
  {
    id: "the-storm-news-publication",
    workflowType: "publishStormWeeklyNews",
    args: [],
    timing: {
      kind: "cron",
      expression: `5 ${PROMOTION_SWEEP_HOURS.join(",")} * * *`,
      timezone: PROMOTION_TIMEZONE,
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "5 minutes",
    workflowExecutionTimeout: "4 hours",
    memo: "Publish only the exact reviewed Storm news and settle per-destination receipts",
    initialPauseNote:
      "Awaiting production approved-draft publication acceptance",
  },
  {
    id: "the-storm-reddit-outreach",
    workflowType: "runStormRedditOutreach",
    args: [],
    timing: { kind: "interval", every: REDDIT_OUTREACH_INTERVAL_MS },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "1 minute",
    workflowExecutionTimeout: "15 minutes",
    memo: "Match recent Minecraft server requests and reply within the Pacific daily limit",
    initialPauseNote:
      "Awaiting signed-in incremental Reddit outreach preview acceptance",
  },
  {
    id: "the-storm-promotion-dispatch",
    workflowType: "dispatchStormPromotion",
    args: [],
    timing: {
      kind: "cron",
      expression: `0 ${PROMOTION_SWEEP_HOURS.join(",")} * * *`,
      timezone: PROMOTION_TIMEZONE,
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "1 minute",
    workflowExecutionTimeout: "8 hours",
    memo: "Dispatch eligible promotion targets; durable claims and buffered posting limits prevent duplicate actions",
    initialPauseNote:
      "Awaiting promotion worker provisioning and eligible live canary acceptance",
  },
  {
    id: "the-storm-promotion-daily",
    workflowType: "reportStormPromotion",
    args: [],
    timing: {
      kind: "cron",
      expression: "0 8 * * *",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "1 hour",
    workflowExecutionTimeout: "10 minutes",
    memo: "Email promotion receipts, blocked destinations, next eligibility and monthly solver spending",
    initialPauseNote:
      "Awaiting promotion worker provisioning and report acceptance",
  },
  {
    id: "the-storm-shop-reconciliation",
    workflowType: "runStormPlotReconciliationWorkflow",
    args: [],
    timing: { kind: "interval", every: "15 minutes" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "5 minutes",
    workflowExecutionTimeout: "12 minutes",
    memo: "Recover expired shop rentals and interrupted placements; skip hibernated servers without waking them",
    initialPauseNote:
      "Awaiting real-server recovery rehearsal and live plugin acceptance",
  },
  {
    id: "the-storm-seasonal-fountain",
    workflowType: "runStormFountainReconciliationWorkflow",
    args: [],
    timing: { kind: "interval", every: "15 minutes" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "5 minutes",
    workflowExecutionTimeout: "5 minutes",
    memo: "Reconcile the approved Winter Vigil lantern or original Spawn Town fountain when Paper is available",
    retiredPauseNotes: [
      "Awaiting approval of the Spawn Town lantern placement and live Paper acceptance",
    ],
  },
  {
    id: "the-storm-seasonal-world",
    workflowType: "runStormSeasonalWorldReconciliationWorkflow",
    args: [],
    timing: { kind: "interval", every: "15 minutes" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "5 minutes",
    workflowExecutionTimeout: "5 minutes",
    memo: "Reconcile seasonal Spawn world overlays and automatic thaw when Paper is available",
    retiredPauseNotes: [
      "Awaiting Snowy/Festive Spawn overlay deployment and sandbox sign-off",
    ],
  },
  {
    id: "the-storm-rwf-recording-archive",
    workflowType: "runRwfRecordingArchiveWorkflow",
    args: [],
    timing: { kind: "interval", every: "1 hour" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "5 minutes",
    workflowExecutionTimeout: "2 hours",
    memo: "Archive finished Red Warfare recordings to object storage and mark them so the plugin may prune them; skip hibernated servers without waking them",
    initialPauseNote:
      "Awaiting 100% candidate traffic for runRwfRecordingArchiveWorkflow and a successful recording archive canary",
  },
]);
