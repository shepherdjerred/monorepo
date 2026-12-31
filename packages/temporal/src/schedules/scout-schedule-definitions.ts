import { ScheduleOverlapPolicy } from "@temporalio/client";
import {
  SCOUT_WORKFLOW_NAMES,
  scoutFixedScheduleId,
  type ScoutStage,
} from "@scout-for-lol/temporal";
import {
  scoutPipelineReconciliationInputCodec,
  scoutPostMatchDiscoveryInputCodec,
  scoutPrematchDiscoveryInputCodec,
} from "@scout-for-lol/temporal/workflow-contracts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  SCOUT_TIP_MODEL,
  type ScoutTipPolicy,
} from "#shared/scout/tip-refresh-contract.ts";
import type { ScheduleDefinition } from "./schedule-types.ts";

const CATCHUP_TIGHT = "5 minutes";
const CATCHUP_RELAXED = "1 hour";
// A game-start announcement is worth nothing late, so a prematch poll the
// server missed by more than a minute is skipped rather than replayed.
const CATCHUP_LIVE = "1 minute";

const INITIAL_PAUSE_NOTE =
  "Paused until the matching Scout Temporal feature family is enabled and legacy work is drained";

// The text is persisted in live schedule state, which is how reconciliation
// recognises the pause as its own; do not reword it.
const CRAWL_PAUSE_NOTE =
  "Paused until the Scout beta worker bundle exports scoutParticipantCrawlWorkflow and the crawl is enabled";

const CRAWL_FRONTIER_PRUNE_PAUSE_NOTE =
  "Paused until the Scout worker bundle exports scoutCrawlFrontierPruneWorkflow and the crawl is enabled";

const RANK_REFRESH_PAUSE_NOTE =
  "Paused until the Scout worker bundle exports scoutRankRefreshWorkflow and the rank refresh is enabled";

// A schedule that sets `retiredPauseNote` clears that exact legacy rollout
// pause in both stages (the crawl, its frontier prune, and the rank refresh):
// both worker bundles export the workflows, and each activity is gated by its
// flag (`scout-participant-crawl-enabled`, `scout-rank-refresh-enabled`) per
// stage. Every other Scout schedule's migration pauses are retired on beta only.
const BETA_RETIRED_PAUSE_NOTES = [
  CRAWL_PAUSE_NOTE,
  CRAWL_FRONTIER_PRUNE_PAUSE_NOTE,
  RANK_REFRESH_PAUSE_NOTE,
  INITIAL_PAUSE_NOTE,
  "Paused until the matching Scout Temporal feature family is enabled",
];

type ScoutInterval =
  | "20 seconds"
  | "30 seconds"
  | "1 minute"
  | "5 minutes"
  | "15 minutes"
  | "1 hour";

type ScoutSchedule = {
  readonly name: string;
  readonly workflowType: string;
  readonly args: unknown[];
};

type ScoutIntervalSchedule = ScoutSchedule & {
  readonly every: ScoutInterval;
  readonly catchupWindow?: "1 minute" | "5 minutes" | "1 hour";
  readonly offset?: "5 minutes";
  /** Created paused in `prod` only, with this note. */
  readonly prodInitialPauseNote?: string;
  /** Exact legacy rollout pause note reconciliation may clear in both stages. */
  readonly retiredPauseNote?: string;
};

type ScoutCronSchedule = ScoutSchedule & {
  readonly expression: string;
  readonly timezone?: string;
  readonly catchupWindow?: "1 hour" | "12 hours";
  /** Created paused in `prod` only, with this note. */
  readonly prodInitialPauseNote?: string;
  /** Exact legacy rollout pause note reconciliation may clear in both stages. */
  readonly retiredPauseNote?: string;
};

function retiredPauseNotes(
  stage: ScoutStage,
  schedule: ScoutIntervalSchedule | ScoutCronSchedule,
): Pick<ScheduleDefinition, "retiredPauseNotes"> {
  if (stage === "beta") return { retiredPauseNotes: BETA_RETIRED_PAUSE_NOTES };
  return schedule.retiredPauseNote === undefined
    ? {}
    : { retiredPauseNotes: [schedule.retiredPauseNote] };
}

function initialPauseNote(
  stage: ScoutStage,
  schedule: ScoutIntervalSchedule | ScoutCronSchedule,
): Pick<ScheduleDefinition, "initialPauseNote"> {
  return stage === "prod" && schedule.prodInitialPauseNote !== undefined
    ? { initialPauseNote: schedule.prodInitialPauseNote }
    : {};
}

function scoutWorkflowTaskQueue(stage: ScoutStage) {
  return stage === "beta" ? TASK_QUEUES.SCOUT_BETA : TASK_QUEUES.SCOUT_PROD;
}

function intervalSchedule(
  stage: ScoutStage,
  schedule: ScoutIntervalSchedule,
): ScheduleDefinition {
  return {
    namespace: stage,
    id: scoutFixedScheduleId(stage, schedule.name),
    workflowType: schedule.workflowType,
    args: schedule.args,
    timing: {
      kind: "interval",
      every: schedule.every,
      ...(schedule.offset === undefined ? {} : { offset: schedule.offset }),
    },
    taskQueue: scoutWorkflowTaskQueue(stage),
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: schedule.catchupWindow ?? CATCHUP_RELAXED,
    memo: `Scout ${stage} ${schedule.name}`,
    ...retiredPauseNotes(stage, schedule),
    ...initialPauseNote(stage, schedule),
  };
}

function cronSchedule(
  stage: ScoutStage,
  schedule: ScoutCronSchedule,
): ScheduleDefinition {
  return {
    namespace: stage,
    id: scoutFixedScheduleId(stage, schedule.name),
    workflowType: schedule.workflowType,
    args: schedule.args,
    timing: {
      kind: "cron",
      expression: schedule.expression,
      timezone: schedule.timezone ?? "UTC",
    },
    taskQueue: scoutWorkflowTaskQueue(stage),
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: schedule.catchupWindow ?? CATCHUP_RELAXED,
    memo: `Scout ${stage} ${schedule.name}`,
    ...retiredPauseNotes(stage, schedule),
    ...initialPauseNote(stage, schedule),
  };
}

function schedulesForStage(stage: ScoutStage): ScheduleDefinition[] {
  return [
    intervalSchedule(stage, {
      name: "prematch-poll",
      // Live-game detection, with the prematch maintenance sweeps at the end
      // of each poll.
      workflowType: SCOUT_WORKFLOW_NAMES.prematchDiscovery,
      args: [scoutPrematchDiscoveryInputCodec.serialize({ stage })],
      every: "30 seconds",
      catchupWindow: CATCHUP_LIVE,
    }),
    intervalSchedule(stage, {
      name: "postmatch-discovery",
      workflowType: SCOUT_WORKFLOW_NAMES.postMatchDiscovery,
      args: [
        scoutPostMatchDiscoveryInputCodec.serialize({
          stage,
          trigger: "schedule",
        }),
      ],
      every: "1 minute",
      catchupWindow: CATCHUP_TIGHT,
    }),
    intervalSchedule(stage, {
      // Both Scout worker bundles export the workflow and the crawl itself
      // stays gated by `scout-participant-crawl-enabled` per stage.
      retiredPauseNote: CRAWL_PAUSE_NOTE,
      name: "participant-crawl",
      workflowType: SCOUT_WORKFLOW_NAMES.participantCrawl,
      args: [{ stage, trigger: "schedule" }],
      every: "1 minute",
      catchupWindow: CATCHUP_LIVE,
    }),
    intervalSchedule(stage, {
      // Bounds the crawl's work queue (`CrawlFrontier`).
      retiredPauseNote: CRAWL_FRONTIER_PRUNE_PAUSE_NOTE,
      name: "crawl-frontier-prune",
      workflowType: SCOUT_WORKFLOW_NAMES.crawlFrontierPrune,
      args: [{ stage, trigger: "schedule" }],
      every: "15 minutes",
      catchupWindow: CATCHUP_RELAXED,
    }),
    intervalSchedule(stage, {
      name: "ingestion-reconciliation",
      workflowType: "scoutIngestionReconciliationWorkflow",
      args: [{ stage, trigger: "schedule" }],
      every: "1 minute",
    }),
    intervalSchedule(stage, {
      name: "pipeline-reconciliation-v2",
      workflowType: SCOUT_WORKFLOW_NAMES.pipelineReconciliation,
      args: [
        scoutPipelineReconciliationInputCodec.serialize({
          stage,
          trigger: "schedule",
        }),
      ],
      every: "1 minute",
      catchupWindow: CATCHUP_TIGHT,
    }),
    intervalSchedule(stage, {
      name: "notification-intent-expiry",
      workflowType: "scoutBackgroundJobWorkflow",
      args: [{ stage, kind: "notification-intent-expiry" }],
      every: "5 minutes",
      catchupWindow: CATCHUP_TIGHT,
    }),
    intervalSchedule(stage, {
      name: "support-inbox",
      workflowType: "scoutBackgroundJobWorkflow",
      args: [{ stage, kind: "support-inbox" }],
      every: "1 minute",
      catchupWindow: CATCHUP_TIGHT,
    }),
    intervalSchedule(stage, {
      name: "competition-refresh",
      workflowType: "scoutBackgroundJobWorkflow",
      args: [{ stage, kind: "competition-refresh" }],
      every: "15 minutes",
    }),
    intervalSchedule(stage, {
      name: "clash-snapshot",
      workflowType: "scoutBackgroundJobWorkflow",
      args: [{ stage, kind: "clash-snapshot" }],
      every: "15 minutes",
      prodInitialPauseNote: INITIAL_PAUSE_NOTE,
    }),
    intervalSchedule(stage, {
      name: "competition-scheduled-updates",
      workflowType: "scoutBackgroundJobWorkflow",
      args: [{ stage, kind: "competition-scheduled-updates" }],
      every: "1 minute",
      catchupWindow: CATCHUP_TIGHT,
    }),
    intervalSchedule(stage, {
      name: "competition-validation",
      workflowType: "scoutBackgroundJobWorkflow",
      args: [{ stage, kind: "competition-validation" }],
      every: "1 hour",
    }),
    intervalSchedule(stage, {
      name: "summoner-index-backfill",
      workflowType: "scoutBackgroundJobWorkflow",
      args: [{ stage, kind: "summoner-index-backfill" }],
      every: "1 hour",
    }),
    intervalSchedule(stage, {
      name: "report-schedule-reconciler",
      workflowType: "scoutReportScheduleReconcilerWorkflow",
      args: [{ stage }],
      every: "1 minute",
    }),
    intervalSchedule(stage, {
      name: "progression-reconciliation",
      workflowType: "scoutBackgroundJobWorkflow",
      args: [{ stage, kind: "progression-reconciliation" }],
      every: "1 minute",
      catchupWindow: CATCHUP_TIGHT,
    }),
    intervalSchedule(stage, {
      name: "report-lake-fold",
      workflowType: "scoutReportLakeWorkflow",
      args: [{ stage, kind: "fold" }],
      every: "15 minutes",
      catchupWindow: CATCHUP_RELAXED,
      offset: "5 minutes",
    }),
    cronSchedule(stage, {
      name: "report-lake-rebuild",
      workflowType: "scoutReportLakeWorkflow",
      args: [{ stage, kind: "rebuild" }],
      expression: "0 2 * * *",
    }),
    cronSchedule(stage, {
      // Refreshes the current rank of tracked players with no rank evidence in
      // the last seven days. Riot calls run at backfill priority on the
      // background queue, as the other backfills do. The
      // `scout-rank-refresh-enabled` flag is the kill switch.
      retiredPauseNote: RANK_REFRESH_PAUSE_NOTE,
      name: "rank-refresh",
      workflowType: SCOUT_WORKFLOW_NAMES.rankRefresh,
      args: [{ stage, trigger: "schedule" }],
      expression: "0 5 * * *",
      catchupWindow: "12 hours",
    }),
    cronSchedule(stage, {
      name: "player-pruning",
      workflowType: "scoutBackgroundJobWorkflow",
      args: [{ stage, kind: "player-pruning" }],
      expression: "0 3 * * *",
    }),
    cronSchedule(stage, {
      name: "removed-guild-cleanup",
      workflowType: "scoutBackgroundJobWorkflow",
      args: [{ stage, kind: "removed-guild-cleanup" }],
      expression: "0 4 * * *",
    }),
    cronSchedule(stage, {
      name: "match-time-rebuild",
      workflowType: "scoutBackgroundJobWorkflow",
      args: [{ stage, kind: "match-time-rebuild" }],
      expression: "0 */6 * * *",
    }),
    cronSchedule(stage, {
      name: "outreach",
      workflowType: "scoutBackgroundJobWorkflow",
      args: [{ stage, kind: "outreach" }],
      expression: "0 10 * * *",
    }),
    cronSchedule(stage, {
      name: "conversion-check",
      workflowType: "scoutBackgroundJobWorkflow",
      args: [{ stage, kind: "conversion-check" }],
      expression: "30 10 * * *",
    }),
  ];
}

const TIP_REFRESH_POLICY = {
  model: SCOUT_TIP_MODEL,
  maxCostUsd: 20,
  afterDataDragonVersion: "16.23.1",
} satisfies ScoutTipPolicy;

export const SCOUT_SCHEDULES: ScheduleDefinition[] = [
  {
    namespace: "prod",
    id: "support-content-moderation",
    workflowType: "runSupportModeration",
    args: [],
    timing: { kind: "interval", every: "1 minute" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: CATCHUP_LIVE,
    workflowExecutionTimeout: "2 minutes",
    initialPauseNote:
      "Awaiting Support moderation safety acceptance and credential bindings",
    memo: "Classify outstanding Support submissions without putting content in Workflow history",
  },
  {
    namespace: "prod",
    id: "support-github-replies",
    workflowType: "dispatchSupportGitHubReply",
    args: [],
    timing: { kind: "interval", every: "1 minute" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: CATCHUP_LIVE,
    workflowExecutionTimeout: "2 minutes",
    initialPauseNote:
      "Awaiting the dedicated GitHub reply worker and scoped credentials",
    memo: "Deliver a human-approved Scout Support reply to its original public GitHub issue",
  },
  {
    namespace: "prod",
    id: "scout-tip-weekly-refresh",
    workflowType: "runScoutTipRefresh",
    args: [TIP_REFRESH_POLICY],
    timing: {
      kind: "cron",
      expression: "0 8 * * 2",
      timezone: "America/Los_Angeles",
    },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    workflowExecutionTimeout: "2 hours",
    memo: "Refresh existing Scout tips for a Data Dragon version landed on main",
  },
  ...schedulesForStage("beta"),
  ...schedulesForStage("prod"),
];
