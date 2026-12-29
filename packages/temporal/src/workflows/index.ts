import type { DataDragonUpdateResult } from "#shared/data-dragon-types.ts";
import { runScoutDataDragonUpdate as _runScoutDataDragonUpdate } from "./scout/data-dragon.ts";
import {
  workerDeploymentCanaryWorkflow as workerDeploymentCanaryWorkflowImplementation,
  type WorkerDeploymentCanaryInput,
} from "./worker-deployment-canary.ts";

// Promotion & Storm workflows
export {
  dispatchStormPromotion,
  manageStormPromotion,
  reportStormPromotion,
  reportStormPromotionAcceptance,
  restoreStormRedditAccount,
  runStormPromotion,
} from "./promotion/index.ts";
export { resolveStormPromotionAbsence } from "./promotion/absence-resolution.ts";
export { allocateStormPromotionAi } from "./promotion/ai-allocation.ts";
export {
  reconcileStormRedditReply,
  runStormRedditOutreach,
} from "./promotion/reddit-outreach.ts";
export {
  publishStormWeeklyNews,
  scanStormWeeklyNews,
} from "./promotion/news.ts";
export { runRwfRecordingArchiveWorkflow } from "./homelab/rwf-recording-archive.ts";
export { runStormPlotReconciliationWorkflow } from "./homelab/storm-plots.ts";
export { stormSeasonalCalendar } from "./homelab/storm-seasonal-calendar.ts";
export { runStormFountainReconciliationWorkflow } from "./homelab/storm-seasonal-fountain.ts";
export { runStormSeasonalWorldReconciliationWorkflow } from "./homelab/storm-seasonal-world.ts";
export { maintainStormForumWorkflow } from "./homelab/storm-forum.ts";

// Notification & CI workflows
export { runDailyNotificationCanary } from "./notification-canary.ts";
export { runWoodpeckerLogRetention } from "./ci/woodpecker-retention.ts";
export {
  runCiMaintenanceCoordinator,
  runCiMaintenanceTick,
} from "./ci/maintenance.ts";
export { runMergeTick } from "./ci/merge.ts";
export { runCiExtendedVerifyWorkflow } from "./ci/extended-verify.ts";
export { runMainVulnScanWorkflow } from "./ci/main-vuln-scan.ts";
export { runCiWorkspaceReaperWorkflow } from "./ci/ci-workspace-reaper.ts";
export { cancelCiPipelinesWorkflow } from "./ci/cancel-ci-pipelines.ts";
export { checkPrMergeConflictsWorkflow } from "./ci/check-pr-merge-conflicts.ts";
export { codeReviewCoordinatorWorkflow } from "./ci/code-review-coordinator.ts";
export { prCodeReviewWorkflow } from "./ci/pr-code-review.ts";

// Homelab, Repo & Maintenance workflows
export { fetchSkillCappedManifest } from "./homelab/fetcher.ts";
export { generateDependencySummary } from "./deps-summary.ts";
export { runDnsAudit } from "./homelab/dns-audit.ts";
export { runGitBackupWorkflow } from "./repo/git-backup-workflow.ts";
export { runZfsMaintenanceWorkflow } from "./homelab/zfs-maintenance.ts";
export { runBugsinkHousekeepingWorkflow } from "./bugsink.ts";
export { runVeleroOrphanAuditWorkflow } from "./homelab/velero-orphan-audit.ts";
export { runLlmCatalogRefresh } from "./llm-catalog-refresh.ts";
export { runHomelabCrdImportsRefresh } from "./homelab/homelab-crd-imports-refresh.ts";
export { runPokeemeraldDataRefresh } from "./dpp-pokeemerald-data-refresh.ts";
export { runHomelabAuditWorkflow } from "./homelab/homelab-audit.ts";
export { runLinkRotScanWorkflow } from "./link-rot-scan.ts";
export { runScheduleRehearsalWorkflow } from "./schedule-rehearsal.ts";
export {
  runBunCacheGcWorkflow,
  runKometaWorkflow,
  runTrivyDbRefreshWorkflow,
  runTurboCacheCleanWorkflow,
  runUvCachePruneWorkflow,
} from "./maintenance.ts";
export { runPqKeyExchangeProbe } from "./homelab/pq-key-exchange-probe.ts";
export { runSiteHealthAudit } from "./homelab/site-health-audit.ts";
export { runAppleAscAudit } from "./apple/apple-asc-audit.ts";
export {
  runCloudflareR2Usage,
  runWebInsightsMonitor,
} from "./homelab/web-insights-monitor.ts";
export { runBackblazeInventory } from "./homelab/backblaze-inventory.ts";
export { runSeaweedfsLifecycleEnforcer } from "./maintenance/seaweedfs-lifecycle.ts";
export { runDeliveryArtifactRetention } from "./maintenance/delivery-artifact-retention.ts";
export { runArtifactsCleanup } from "./maintenance/artifacts-cleanup.ts";
export { runContainerFaultWatch } from "./maintenance/container-fault-watch.ts";
export { runHubRetentionPurge } from "./maintenance/hub-retention.ts";
export { runStormStaffRetention } from "./maintenance/storm-staff-retention.ts";
export { runBrowserFreshnessCheck } from "./maintenance/browser-freshness.ts";
export { runScheduleReruns } from "./maintenance/schedule-reruns.ts";
export { runStarlightKarmaRecap } from "./maintenance/starlight-karma-recap.ts";
export { runTestEngineBackfill } from "./maintenance/test-engine-backfill.ts";
export { runTrackerAttachmentCleanup } from "./maintenance/tracker-attachments.ts";
export { runFreshRssSyncWorkflow } from "./homelab/freshrss.ts";
export { runFeedsRefreshWorkflow } from "./homelab/feeds-refresh.ts";
export { runOrangeRankSnapshotWorkflow } from "./homelab/orange-rank-snapshot.ts";
export { runFlagInventorySync } from "./flag-inventory-sync.ts";

// Home Assistant workflows
export {
  goodMorningGetUp,
  goodMorningPreheat,
  goodMorningWakeUp,
} from "./ha/good-morning.ts";
export { goodNight } from "./ha/good-night.ts";
export { welcomeHome } from "./ha/welcome-home.ts";
export { leavingHome } from "./ha/leaving-home.ts";
export { reconcileLock } from "./ha/reconcile-lock.ts";
export { reconcileClimate } from "./ha/reconcile-climate.ts";
export { reconcileChristmasTree } from "./ha/reconcile-christmas-tree.ts";
export { applyClimateSchedule } from "./ha/apply-climate-schedule.ts";
export { reconcileRoborock } from "./ha/reconcile-roborock.ts";
export { petCareAlerts } from "./ha/pet-care-alerts.ts";
export { runLitterRobotMetricsPoll } from "./ha/litter-robot-metrics.ts";
export { runVacuumIfNotHome } from "./ha/run-vacuum-if-not-home.ts";
export { motionLight } from "./ha/motion-light.ts";
export { sleepAc, sleepMusic } from "./ha/sleep.ts";

// Scout & Report workflows
export { runScoutImageGcWorkflow } from "./scout/scout-image-gc.ts";
export { runScoutLanePriorsWeeklyRefresh } from "./scout/lane-prior-refresh.ts";
export { runScoutChampionMetaRefresh } from "./scout/champion-meta-refresh.ts";
export { runScoutTipPatch, runScoutTipRefresh } from "./scout/tip-refresh.ts";
export { runScoutShowcaseRefresh } from "./scout/scout-showcase-refresh.ts";
export { runScoutQueueWindowsWatch } from "./scout/scout-queue-windows.ts";
export { runScoutSeasonRefreshWorkflow } from "./scout/scout-season-refresh.ts";
export { monitorReportFreshness } from "./scout/report-freshness.ts";
export { deliverReportWorkflow } from "./scout/report-delivery.ts";

export async function runScoutDataDragonVersionCheck(
  reportTaskQueue?: string,
): Promise<DataDragonUpdateResult | undefined> {
  return _runScoutDataDragonUpdate("version-check", reportTaskQueue);
}

export async function runScoutDataDragonWeeklyRefresh(
  reportTaskQueue?: string,
): Promise<DataDragonUpdateResult | undefined> {
  return _runScoutDataDragonUpdate("weekly-refresh", reportTaskQueue);
}

// Agent, Chat, Photon & Discord workflows
export { agentTaskWorkflow } from "./agent-task.ts";
export { agentChatWorkflow } from "./agent-chat.ts";
export { agentChatTurnReceiptWorkflow } from "./agent-chat-turn-receipt.ts";
export { agentChatCatalogWorkflow } from "./agent-chat-catalog.ts";
export { scheduledAgentChatTurnWorkflow } from "./scheduled-agent-chat-turn.ts";
export { discordAgentChatWorkflow } from "./discord-agent-chat.ts";
export { httpAgentChatWorkflow } from "./http-agent-chat.ts";
export { photonConversationWorkflow } from "./photon/conversation.ts";
export { photonAgentChatWorkflow } from "./photon/message.ts";
export {
  runDiscordArchiveBackfill,
  runDiscordArchiveChannelBackfill,
  runDiscordArchiveChannelOverlap,
  runDiscordArchiveDaily,
  runDiscordArchiveInventory,
} from "./discord-archive/discord-archive.ts";
export { runDiscordArchivePublishStats } from "./discord-archive/discord-archive-publish-stats.ts";
export { runGlitterContextRefresh } from "./glitter/glitter-context-refresh.ts";
export { runGlitterContextAudit } from "./glitter/glitter-context-audit.ts";

// Billing, Finance & Ops workflows
export {
  runAnthropicBatchReconciliation,
  runLlmBilledCostReconciliation,
  runLlmBudgetTotalsCheck,
  runLlmPriceBackfill,
} from "./llm-billed-cost.ts";
export { runExternalAccountMonitoring } from "./billing/external-account-monitoring.ts";
export { runMonarchExportWorkflow } from "./monarch/monarch-export-workflow.ts";
export {
  financeDailyPipelineWorkflow,
  mailboxSafetySweepWorkflow,
} from "./billing/exports.ts";
export { runOpsDigest, runOpsSnapshot } from "./ops-snapshot.ts";
export { runAgentDeliverySync } from "./ops/agent-delivery-sync.ts";
export { runAgentsDispatchTickWorkflow } from "./agents-dispatch.ts";
export {
  runOpsCiDashboard,
  runOpsCiDashboardTimings,
} from "./ops/ci-dashboard.ts";
export { runCiBudgetAuditWorkflow } from "./ops/ci-budget-audit.ts";
export { runRenovateDeltaEnrichment } from "./ops/renovate-delta-enrichment.ts";
export {
  runDailyRenovateRanking,
  runRenovateBundleDispatch,
  runRenovateProposalCanary,
  runWeeklyRenovateSweepReminder,
} from "./ops/renovate-automation.ts";
export { pollWorkflowFailuresWorkflow } from "./workflow-failure-watch.ts";

export const workerDeploymentCanaryWorkflow = (
  input: WorkerDeploymentCanaryInput,
): Promise<void> => {
  workerDeploymentCanaryWorkflowImplementation(input);
  return Promise.resolve();
};

// Delivery workflows
export {
  deliveryDeploymentWorkflow,
  deliveryDispatchWorkflow,
  deliveryForumBaselineWorkflow,
  deliveryHandoffWorkflow,
  deliveryHousekeepingWorkflow,
  deliveryPlatformRecoveryWorkflow,
  deliveryWorkerRecoveryWorkflow,
} from "./delivery.ts";

// Infra & Streambot workflows
export {
  runAnalyticsMaintenanceWorkflow,
  runAnalyticsPinterestSyncWorkflow,
  runStormDiscordInvitesSyncWorkflow,
} from "./infra/analytics.ts";
export {
  antispamShadowBackfillWorkflow,
  runAntispamDailyMaintenanceWorkflow,
  runAntispamReconcileWorkflow,
} from "./infra/antispam.ts";
export { runDdnsSyncWorkflow } from "./infra/ddns-workflow.ts";
export { runEtcdSnapshotWorkflow } from "./infra/etcd-snapshot.ts";
export {
  reconcileStreambotPlaybackWorkflow,
  refreshStreambotSportsListingsWorkflow,
} from "./streambot/streambot.ts";

// Media workflows
export {
  acquireMediaReleaseWorkflow,
  acquireMediaSubtitlesWorkflow,
  checkMediaLinksWorkflow,
  cleanupMediaUpgradeWorkflow,
  collectMediaLibraryDiskFilesWorkflow,
  compareMediaPlexPresentationWorkflow,
  deliverMediaNotificationWorkflow,
  dispatchMediaOutboxWorkflow,
  expandCatalogRequestsWorkflow,
  expandMediaRequestWorkflow,
  handOverLegacyTitlesWorkflow,
  installMediaSubtitleWorkflow,
  maintainMediaSubtitleJobV1Workflow,
  maintainMediaSubtitlesV1Workflow,
  maintainMediaTorrentWorkflow,
  matchProviderFeedSourceWorkflow,
  matchSeriesPackFeedSourceWorkflow,
  observeMediaCapacityWorkflow,
  observePlexEventHintWorkflow,
  reconcileMediaPlaybackWorkflow,
  reconcileMediaWorkflow,
  refreshMediaCatalogWorkflow,
  refreshMediaQualityGuidesWorkflow,
  restoreMediaWorkflow,
  retainMediaWorkflow,
  scanMediaLibraryWorkflow,
  sweepMediaWorkflow,
  syncMediaPlexPresentationWorkflow,
} from "./media/exports.ts";
