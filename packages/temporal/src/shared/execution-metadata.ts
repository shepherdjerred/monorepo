import {
  buildTemporalExecutionStartMetadata,
  ExecutionEnvironmentSchema,
  ExecutionMetadataSchema,
  ReleaseCommitSchema,
  type ExecutionDomain,
  type ExecutionEnvironment,
  type ExecutionMetadata,
  type ExecutionTrigger,
  type TemporalExecutionStartMetadata,
} from "@scout-for-lol/temporal/execution-metadata";
import { TASK_QUEUES, type TaskQueue } from "./task-queues.ts";

export type TemporalBootstrapMetadata = {
  readonly environment: ExecutionEnvironment;
  readonly releaseCommit: string;
};

const EXECUTION_DOMAINS_BY_TASK_QUEUE: Readonly<
  Record<TaskQueue, ExecutionDomain>
> = {
  [TASK_QUEUES.PROMOTION]: "agent",
  [TASK_QUEUES.PROMOTION_CONTROL]: "agent",
  [TASK_QUEUES.WORKFLOWS]: "platform",
  [TASK_QUEUES.STREAMBOT]: "platform",
  [TASK_QUEUES.DELIVERY]: "platform",
  [TASK_QUEUES.DELIVERY_PLATFORM]: "platform",
  [TASK_QUEUES.DELIVERY_WORKFLOWS]: "platform",
  [TASK_QUEUES.HOME]: "home",
  [TASK_QUEUES.MEDIA_NETWORK]: "home",
  [TASK_QUEUES.MEDIA_FILES]: "home",
  [TASK_QUEUES.REPORTS]: "reports",
  [TASK_QUEUES.INFRA]: "infra",
  [TASK_QUEUES.OPS]: "infra",
  [TASK_QUEUES.MINING_RESET]: "infra",
  [TASK_QUEUES.STORM_FORUM_BETA]: "infra",
  [TASK_QUEUES.STORM_FORUM_PROD]: "infra",
  [TASK_QUEUES.REPO_AUTOMATION]: "repo",
  [TASK_QUEUES.PR_CONFLICTS]: "repo",
  [TASK_QUEUES.MERGE]: "repo",
  [TASK_QUEUES.RENOVATE_PROPOSAL]: "repo",
  [TASK_QUEUES.RENOVATE_VERIFICATION]: "repo",
  [TASK_QUEUES.CODE_REVIEW]: "repo",
  [TASK_QUEUES.SCOUT]: "scout",
  [TASK_QUEUES.MAINTENANCE]: "maintenance",
  [TASK_QUEUES.BILLING]: "platform",
  [TASK_QUEUES.MONARCH]: "platform",
  [TASK_QUEUES.FINANCE]: "platform",
  [TASK_QUEUES.ETCD_BACKUP]: "infra",
  [TASK_QUEUES.AGENT_CHAT_DISPATCH]: "agent",
  [TASK_QUEUES.AGENT_CHAT_RECEIPTS]: "agent",
  [TASK_QUEUES.AGENT_CHAT_INGRESS]: "platform",
  [TASK_QUEUES.AGENT_CHAT_DELIVERY]: "platform",
  [TASK_QUEUES.AGENT_CHAT_PHOTON]: "platform",
  [TASK_QUEUES.SCOUT_BETA]: "scout",
  [TASK_QUEUES.SCOUT_PROD]: "scout",
  [TASK_QUEUES.AGENT_TASK]: "agent",
  [TASK_QUEUES.DISCORD_ARCHIVE]: "glitter",
  [TASK_QUEUES.GLITTER_CONTEXT]: "glitter",
};

export function parseTemporalBootstrapMetadata(
  environment: string | undefined,
  releaseCommit: string | undefined,
): TemporalBootstrapMetadata {
  const normalizedEnvironment =
    environment === "production" ? "prod" : environment;
  return {
    environment: ExecutionEnvironmentSchema.parse(normalizedEnvironment),
    releaseCommit: ReleaseCommitSchema.parse(releaseCommit),
  };
}

export function executionDomainForTaskQueue(
  taskQueue: TaskQueue,
): ExecutionDomain {
  return EXECUTION_DOMAINS_BY_TASK_QUEUE[taskQueue];
}

/** A role can poll several queues while still representing one telemetry domain. */
export function executionDomainForTaskQueues(
  taskQueues: readonly TaskQueue[],
): ExecutionDomain {
  const first = taskQueues[0];
  if (first === undefined) {
    return "platform";
  }
  const domain = executionDomainForTaskQueue(first);
  return taskQueues.every(
    (taskQueue) => executionDomainForTaskQueue(taskQueue) === domain,
  )
    ? domain
    : "platform";
}

// Every new central Workflow execution (declared Schedule, ad-hoc client
// start, or dynamic agent-task schedule) now targets the single
// TASK_QUEUES.WORKFLOWS dispatch queue, so executionDomainForTaskQueue alone
// resolves "platform" for everything — home, reports, maintenance, repo, and
// Scout workflows included — and the Domain search attribute loses the power
// to distinguish them. Each workflow's ACTUAL Activity queue (its
// proxyActivities({ taskQueue }) call) still reflects its real domain, so
// this table is derived from that ground truth, not guessed from names.
// Falls back to executionDomainForTaskQueue for any workflowType not listed
// here (new workflows land as "platform" until added, rather than failing).
const WORKFLOW_TYPE_DOMAINS: Readonly<Record<string, ExecutionDomain>> = {
  // packages/temporal/src/workflows/maintenance.ts (TASK_QUEUES.MAINTENANCE)
  runKometaWorkflow: "maintenance",
  runBunCacheGcWorkflow: "maintenance",
  runUvCachePruneWorkflow: "maintenance",
  runTrivyDbRefreshWorkflow: "maintenance",
  runTurboCacheCleanWorkflow: "maintenance",
  // security-schedule-definitions.ts workflows also dispatch to
  // TASK_QUEUES.MAINTENANCE, although they do not touch the CI cache PVCs.
  runMainVulnScanWorkflow: "maintenance",
  runLinkRotScanWorkflow: "maintenance",

  // TASK_QUEUES.INFRA
  runAnalyticsMaintenanceWorkflow: "infra",
  runAnalyticsPinterestSyncWorkflow: "infra",
  runAntispamReconcileWorkflow: "infra",
  runAntispamDailyMaintenanceWorkflow: "infra",
  antispamShadowBackfillWorkflow: "infra",
  runStormDiscordInvitesSyncWorkflow: "infra",
  runStormFountainReconciliationWorkflow: "infra",
  runStormSeasonalWorldReconciliationWorkflow: "infra",
  runDdnsSyncWorkflow: "infra",
  runBugsinkHousekeepingWorkflow: "infra",
  runVeleroOrphanAuditWorkflow: "infra",
  runZfsMaintenanceWorkflow: "infra",
  runDnsAudit: "infra",
  runHomelabCrdImportsRefresh: "infra",
  runHomelabAuditWorkflow: "infra",
  runCiWorkspaceReaperWorkflow: "infra",
  runTrackerAttachmentCleanup: "infra",
  runContainerFaultWatch: "infra",
  runHubRetentionPurge: "infra",
  runStormStaffRetention: "infra",
  runBrowserFreshnessCheck: "infra",
  runStarlightKarmaRecap: "infra",
  runSeaweedfsLifecycleEnforcer: "infra",
  runDeliveryArtifactRetention: "infra",
  runScheduleReruns: "infra",
  runPqKeyExchangeProbe: "infra",
  runSiteHealthAudit: "infra",
  runAppleAscAudit: "infra",
  runWebInsightsMonitor: "infra",
  runCloudflareR2Usage: "infra",
  runBackblazeInventory: "infra",
  runArtifactsCleanup: "infra",
  runOpsSnapshot: "infra",
  runOpsCiDashboard: "infra",
  runOpsCiDashboardTimings: "infra",
  runOpsDigest: "infra",
  runRenovateDeltaEnrichment: "infra",
  maintainStormForumWorkflow: "infra",
  stormSeasonalCalendar: "infra",

  // TASK_QUEUES.MERGE
  runMergeTick: "repo",
  // TASK_QUEUES.REPO_AUTOMATION
  runGitBackupWorkflow: "repo",
  runLlmCatalogRefresh: "repo",
  fetchSkillCappedManifest: "repo",
  runFreshRssSyncWorkflow: "repo",
  runFeedsRefreshWorkflow: "repo",
  runOrangeRankSnapshotWorkflow: "repo",
  runFlagInventorySync: "repo",
  runLlmBilledCostReconciliation: "platform",
  runExternalAccountMonitoring: "platform",
  runMonarchExportWorkflow: "platform",
  financeDailyPipelineWorkflow: "platform",
  mailboxSafetySweepWorkflow: "platform",
  runEtcdSnapshotWorkflow: "infra",
  generateDependencySummary: "repo",
  runDailyRenovateRanking: "repo",
  runRenovateBundleDispatch: "repo",
  runRenovateProposalCanary: "repo",
  runPokeemeraldDataRefresh: "repo",
  cancelCiPipelinesWorkflow: "repo",
  // TASK_QUEUES.PR_CONFLICTS
  checkPrMergeConflictsWorkflow: "repo",
  // TASK_QUEUES.CODE_REVIEW
  codeReviewCoordinatorWorkflow: "repo",
  prCodeReviewWorkflow: "repo",

  // TASK_QUEUES.REPORTS
  pollWorkflowFailuresWorkflow: "reports",
  monitorReportFreshness: "reports",
  deliverReportWorkflow: "reports",

  // TASK_QUEUES.HOME
  runVacuumIfNotHome: "home",
  goodMorningPreheat: "home",
  goodMorningWakeUp: "home",
  goodMorningGetUp: "home",
  goodNight: "home",
  welcomeHome: "home",
  leavingHome: "home",
  reconcileLock: "home",
  reconcileClimate: "home",
  reconcileChristmasTree: "home",
  applyClimateSchedule: "home",
  reconcileRoborock: "home",
  petCareAlerts: "home",
  runLitterRobotMetricsPoll: "home",
  motionLight: "home",
  sleepMusic: "home",
  sleepAc: "home",

  // TASK_QUEUES.DISCORD_ARCHIVE / GLITTER_CONTEXT
  runDiscordArchiveDaily: "glitter",
  runDiscordArchiveBackfill: "glitter",
  runDiscordArchiveChannelBackfill: "glitter",
  runDiscordArchiveChannelOverlap: "glitter",
  runDiscordArchiveInventory: "glitter",
  runDiscordArchivePublishStats: "glitter",
  runGlitterContextRefresh: "glitter",

  // TASK_QUEUES.AGENT_TASK
  agentTaskWorkflow: "agent",
  // TASK_QUEUES.PROMOTION / PROMOTION_CONTROL, with report delivery as a dependency.
  runStormPromotion: "agent",
  runStormRedditOutreach: "agent",
  reconcileStormRedditReply: "agent",
  manageStormPromotion: "agent",
  dispatchStormPromotion: "agent",
  reportStormPromotion: "agent",
  reportStormPromotionAcceptance: "agent",
  scanStormWeeklyNews: "agent",
  publishStormWeeklyNews: "agent",
  agentChatWorkflow: "agent",
  photonConversationWorkflow: "agent",
  photonAgentChatWorkflow: "agent",
  agentChatTurnReceiptWorkflow: "agent",
  agentChatCatalogWorkflow: "agent",
  scheduledAgentChatTurnWorkflow: "agent",
  discordAgentChatWorkflow: "agent",
  httpAgentChatWorkflow: "agent",

  // TASK_QUEUES.SCOUT / SCOUT_BETA / SCOUT_PROD (packages/temporal and
  // @scout-for-lol/temporal workflows)
  runScoutDataDragonVersionCheck: "scout",
  runScoutDataDragonWeeklyRefresh: "scout",
  runScoutLanePriorsWeeklyRefresh: "scout",
  runScoutChampionMetaRefresh: "scout",
  runScoutTipRefresh: "scout",
  runScoutTipPatch: "scout",
  runScoutSeasonRefreshWorkflow: "scout",
  runScoutShowcaseRefresh: "scout",
  runScoutQueueWindowsWatch: "scout",
  runScoutImageGcWorkflow: "scout",
  scoutPostMatchDiscoveryWorkflow: "scout",
  scoutIngestionReconciliationWorkflow: "scout",
  scoutBackgroundJobWorkflow: "scout",
  scoutReportLakeWorkflow: "scout",
  scoutReportScheduleReconcilerWorkflow: "scout",

  // No Activities of its own — a genuinely platform-level canary that
  // exercises Worker Deployment routing, not a domain's own work.
  workerDeploymentCanaryWorkflow: "platform",
};

export function executionDomainForWorkflow(
  workflowType: string,
  taskQueue: TaskQueue,
): ExecutionDomain {
  return (
    WORKFLOW_TYPE_DOMAINS[workflowType] ??
    executionDomainForTaskQueue(taskQueue)
  );
}

export function executionEnvironmentForTaskQueue(
  taskQueue: TaskQueue,
  fallback: ExecutionEnvironment,
): ExecutionEnvironment {
  if (taskQueue === TASK_QUEUES.SCOUT_BETA) return "beta";
  return taskQueue === TASK_QUEUES.SCOUT_PROD ? "prod" : fallback;
}

export function buildExecutionMetadata(input: {
  readonly bootstrap: TemporalBootstrapMetadata;
  readonly workflowType: string;
  readonly taskQueue: TaskQueue;
  readonly trigger: ExecutionTrigger;
}): ExecutionMetadata {
  return ExecutionMetadataSchema.parse({
    Environment: executionEnvironmentForTaskQueue(
      input.taskQueue,
      input.bootstrap.environment,
    ),
    Domain: executionDomainForWorkflow(input.workflowType, input.taskQueue),
    Trigger: input.trigger,
    ReleaseCommit: input.bootstrap.releaseCommit,
  });
}

export function buildExecutionStartMetadata(input: {
  readonly bootstrap: TemporalBootstrapMetadata;
  readonly workflowType: string;
  readonly taskQueue: TaskQueue;
  readonly trigger: ExecutionTrigger;
  readonly summary: string;
  readonly description: string;
}): TemporalExecutionStartMetadata {
  return buildTemporalExecutionStartMetadata({
    metadata: buildExecutionMetadata(input),
    summary: input.summary,
    description: input.description,
  });
}
