import * as promotion from "./promotion/index.ts";
import * as stormNews from "./promotion/news.ts";
import * as redditOutreach from "./promotion/reddit-outreach.ts";
export const {
  runStormRedditOutreach,
  reconcileStormRedditReply,
  runStormPromotion,
  dispatchStormPromotion,
  manageStormPromotion,
  restoreStormRedditAccount,
  resolveStormPromotionAbsence,
  allocateStormPromotionAi,
  reportStormPromotion,
  reportStormPromotionAcceptance,
} = { ...promotion, ...redditOutreach };
export const scanStormWeeklyNews = stormNews.scanStormWeeklyNews;
export const publishStormWeeklyNews = stormNews.publishStormWeeklyNews;
import * as canary from "./notification-canary.ts";
export const runDailyNotificationCanary = canary.runDailyNotificationCanary;
import * as stormForum from "./homelab/storm-forum.ts";
import type { ForumStage } from "@shepherdjerred/storm-forum/contracts";
export const maintainStormForumWorkflow = (stage: ForumStage) =>
  stormForum.maintainStormForumWorkflow(stage);
import { runWoodpeckerLogRetention as _runWoodpeckerLogRetention } from "./ci/woodpecker-retention.ts";
import * as ciMaintenance from "./ci/maintenance.ts";
import * as imageRefresh from "./ci/image-refresh.ts";
export const runImageRefreshWorkflow = imageRefresh.runImageRefreshWorkflow;
export const runImageRefreshServiceWorkflow =
  imageRefresh.runImageRefreshServiceWorkflow;
export const recoverTerminalImageRefreshWorkflow =
  imageRefresh.recoverTerminalImageRefreshWorkflow;
export const runCiMaintenanceTick = ciMaintenance.runCiMaintenanceTick;
export const runCiMaintenanceCoordinator =
  ciMaintenance.runCiMaintenanceCoordinator;
import * as ciExtended from "./ci/extended-verify.ts";
export const runCiExtendedVerifyWorkflow =
  ciExtended.runCiExtendedVerifyWorkflow;
import { fetchSkillCappedManifest as _fetchSkillCappedManifest } from "./homelab/fetcher.ts";
export const runWoodpeckerLogRetention = (
  input: Parameters<typeof _runWoodpeckerLogRetention>[0] = {},
) => _runWoodpeckerLogRetention(input);
import { generateDependencySummary as _generateDependencySummary } from "./deps-summary.ts";
import { runDnsAudit as _runDnsAudit } from "./homelab/dns-audit.ts";
import { runDdnsSyncWorkflow as _runDdnsSyncWorkflow } from "./infra/ddns-workflow.ts";
import { runGitBackupWorkflow as _runGitBackupWorkflow } from "./repo/git-backup-workflow.ts";
import {
  goodMorningGetUp as _goodMorningGetUp,
  goodMorningPreheat as _goodMorningPreheat,
  goodMorningWakeUp as _goodMorningWakeUp,
} from "./ha/good-morning.ts";
import { goodNight as _goodNight } from "./ha/good-night.ts";
import { welcomeHome as _welcomeHome } from "./ha/welcome-home.ts";
import { leavingHome as _leavingHome } from "./ha/leaving-home.ts";
import { applyClimateSchedule as _applyClimateSchedule } from "./ha/apply-climate-schedule.ts";
import { reconcileClimate as _reconcileClimate } from "./ha/reconcile-climate.ts";
import { reconcileLock as _reconcileLock } from "./ha/reconcile-lock.ts";
import { reconcileRoborock as _reconcileRoborock } from "./ha/reconcile-roborock.ts";
import {
  petCareAlerts as _petCareAlerts,
  type PetCareAlertsState,
} from "./ha/pet-care-alerts.ts";
import { runLitterRobotMetricsPoll as _runLitterRobotMetricsPoll } from "./ha/litter-robot-metrics.ts";
import { runVacuumIfNotHome as _runVacuumIfNotHome } from "./ha/run-vacuum-if-not-home.ts";
import { motionLight as _motionLight } from "./ha/motion-light.ts";
import { sleepAc as _sleepAc, sleepMusic as _sleepMusic } from "./ha/sleep.ts";
import type { MotionLightRoom } from "#shared/infra/motion-light.ts";
import type {
  SleepAutomationInput,
  CancelCiPipelinesInput,
  CheckPrMergeConflictsInput,
} from "#shared/schemas.ts";
import { runZfsMaintenanceWorkflow as _runZfsMaintenanceWorkflow } from "./homelab/zfs-maintenance.ts";
import { runStormPlotReconciliationWorkflow as reconcileStormPlots } from "./homelab/storm-plots.ts";
import { runStormFountainReconciliationWorkflow as reconcileFountain } from "./homelab/storm-seasonal-fountain.ts";
import * as seasonal from "./homelab/storm-seasonal-calendar.ts";
import { runRwfRecordingArchiveWorkflow as archiveRwfRecordings } from "./homelab/rwf-recording-archive.ts";
import { runBugsinkHousekeepingWorkflow as _runBugsinkHousekeepingWorkflow } from "./bugsink.ts";
import { runScoutImageGcWorkflow as _runScoutImageGcWorkflow } from "./scout/scout-image-gc.ts";
import type {
  ScoutImageGcInput,
  ScoutImageGcResult,
} from "#activities/scout/scout-image-gc.ts";
import { runVeleroOrphanAuditWorkflow as _runVeleroOrphanAuditWorkflow } from "./homelab/velero-orphan-audit.ts";
import { runScoutDataDragonUpdate as _runScoutDataDragonUpdate } from "./scout/data-dragon.ts";
import { runScoutLanePriorsWeeklyRefresh as _runScoutLanePriorsWeeklyRefresh } from "./scout/lane-prior-refresh.ts";
import type { DataDragonUpdateResult } from "#shared/data-dragon-types.ts";
import type {
  LanePriorRefreshResult,
  LanePriorWorkflowInput,
} from "#activities/lane-prior-refresh.ts";
import { runLlmCatalogRefresh as _runLlmCatalogRefresh } from "./llm-catalog-refresh.ts";
import type { LlmCatalogRefreshResult } from "#activities/agent/llm-catalog-refresh.ts";
import { runHomelabCrdImportsRefresh as _runHomelabCrdImportsRefresh } from "./homelab/homelab-crd-imports-refresh.ts";
import type { HomelabCrdImportsRefreshResult } from "#activities/homelab/homelab-crd-imports-refresh.ts";
import { runPokeemeraldDataRefresh as _runPokeemeraldDataRefresh } from "./dpp-pokeemerald-data-refresh.ts";
import type { PokeemeraldDataRefreshResult } from "#activities/dpp-pokeemerald-data-refresh.ts";
import { runScoutChampionMetaRefresh as _runScoutChampionMetaRefresh } from "./scout/champion-meta-refresh.ts";
import * as scoutTipRefresh from "./scout/tip-refresh.ts";
import type {
  ChampionMetaRefreshResult,
  ChampionMetaWorkflowInput,
} from "#activities/scout/champion-meta-refresh.ts";
import { runScoutShowcaseRefresh as _runScoutShowcaseRefresh } from "./scout/scout-showcase-refresh.ts";
import { runScoutQueueWindowsWatch as _runScoutQueueWindowsWatch } from "./scout/scout-queue-windows.ts";
import type { ScoutQueueWindowsResult } from "#activities/scout/scout-queue-windows.ts";
import type { ScoutShowcaseRefreshResult } from "#activities/scout/scout-showcase-refresh.ts";
import { runScoutSeasonRefreshWorkflow as _runScoutSeasonRefreshWorkflow } from "./scout/scout-season-refresh.ts";
import type {
  ScoutSeasonRefreshInput,
  ScoutSeasonRefreshResult,
} from "#activities/scout/scout-season-refresh.ts";
import { runHomelabAuditWorkflow as _runHomelabAuditWorkflow } from "./homelab/homelab-audit.ts";
import * as maintenanceWorkflows from "./maintenance/index.ts";
import { monitorReportFreshness as _monitorReportFreshness } from "./scout/report-freshness.ts";
import { deliverReportWorkflow as _deliverReportWorkflow } from "./scout/report-delivery.ts";
import type { ReportDeliveryResult } from "#activities/reports/report-delivery.ts";
import type { ReportEnvelopeV1 } from "#shared/reports/report.ts";
import type { RunHomelabAuditWorkflowInput } from "./homelab/homelab-audit.ts";
import { agentTaskWorkflow as _agentTaskWorkflow } from "./agent-task.ts";
import { cancelCiPipelinesWorkflow as _cancelCiPipelinesWorkflow } from "./ci/cancel-ci-pipelines.ts";
import { checkPrMergeConflictsWorkflow as _checkPrMergeConflictsWorkflow } from "./ci/check-pr-merge-conflicts.ts";
import { pollWorkflowFailuresWorkflow as _pollWorkflowFailuresWorkflow } from "./workflow-failure-watch.ts";
import type { PollWorkflowFailuresResult } from "#activities/maintenance/workflow-failure/workflow-failure-watch.ts";
import type { AgentTaskInput } from "#shared/agent/agent-task.ts";
import * as glitterCorpus from "./glitter/glitter-corpus.ts";
import type {
  ChannelStateResult,
  InventoryResult,
} from "#shared/glitter/glitter-corpus-activity-types.ts";
import { runGlitterContextRefresh as _runGlitterContextRefresh } from "./glitter/glitter-context-refresh.ts";
import type {
  GlitterContextRefreshInput,
  GlitterContextRefreshResult,
} from "#activities/glitter/context/refresh/glitter-context-refresh.ts";
import { runGlitterContextAudit as _runGlitterContextAudit } from "./glitter/glitter-context-audit.ts";
import type {
  GlitterContextAuditInput,
  GlitterContextAuditResult,
} from "#activities/glitter/context/audit/glitter-context-audit-schema.ts";
import { runMainVulnScanWorkflow as runMainVulnScanWorkflowImplementation } from "./ci/main-vuln-scan.ts";
import * as linkRotScan from "./link-rot-scan.ts";
import { runScheduleRehearsalWorkflow as runScheduleRehearsalWorkflowImplementation } from "./schedule-rehearsal.ts";
import type { ScheduleRehearsalResult } from "#activities/scout/schedule-rehearsal.ts";
import {
  runKometaWorkflow as runKometaWorkflowImplementation,
  runBunCacheGcWorkflow as runBunCacheGcWorkflowImplementation,
  runUvCachePruneWorkflow as runUvCachePruneWorkflowImplementation,
  runTrivyDbRefreshWorkflow as runTrivyDbRefreshWorkflowImplementation,
  runTurboCacheCleanWorkflow as runTurboCacheCleanWorkflowImplementation,
} from "./maintenance.ts";
import { runFreshRssSyncWorkflow as _runFreshRssSyncWorkflow } from "./homelab/freshrss.ts";
import { runFeedsRefreshWorkflow as _runFeedsRefreshWorkflow } from "./homelab/feeds-refresh.ts";
import type { FeedsRefreshSummary } from "#activities/maintenance/feeds/feeds.ts";
import { runFlagInventorySync as _runFlagInventorySync } from "./flag-inventory-sync.ts";
import type { FlagInventoryResult } from "#activities/flag-inventory-sync.ts";
import {
  workerDeploymentCanaryWorkflow as workerDeploymentCanaryWorkflowImplementation,
  type WorkerDeploymentCanaryInput,
} from "./worker-deployment-canary.ts";
import { runLlmBilledCostReconciliation as _runLlmBilledCostReconciliation } from "./llm-billed-cost.ts";
import { runExternalAccountMonitoring as _runExternalAccountMonitoring } from "./billing/external-account-monitoring.ts";
import * as opsSnapshot from "./ops-snapshot.ts";
import * as brim from "./ops/brim-archive.ts";
import * as agentDeliverySync from "./ops/agent-delivery-sync.ts";
import * as opsCiDashboard from "./ops/ci-dashboard.ts";
import {
  runLlmArchiveIndex as _runLlmArchiveIndex,
  type LlmArchiveIndexWorkflowInput,
} from "./ops/llm-archive-index.ts";
import type { SyncLlmArchiveIndexResult } from "#activities/ops/llm-archive/llm-archive-index.ts";
import { runRenovateDeltaEnrichment as _runRenovateDeltaEnrichment } from "./ops/renovate-delta-enrichment.ts";
import * as renovate from "./ops/renovate-automation.ts";
import * as agentChat from "./agent-chat/entrypoints.ts";
import * as photonMessage from "./photon/message.ts";
import * as photonConversation from "./photon/conversation.ts";
export const photonConversationWorkflow =
  photonConversation.photonConversationWorkflow;
export const photonAgentChatWorkflow = photonMessage.photonAgentChatWorkflow;
export function workerDeploymentCanaryWorkflow(
  input: WorkerDeploymentCanaryInput,
): Promise<void> {
  workerDeploymentCanaryWorkflowImplementation(input);
  return Promise.resolve();
}
export const fetchSkillCappedManifest = (): Promise<void> =>
  _fetchSkillCappedManifest();
export async function runKometaWorkflow(): Promise<void> {
  return runKometaWorkflowImplementation();
}
export const runMainVulnScanWorkflow = () =>
  runMainVulnScanWorkflowImplementation();
export const runCiWorkspaceReaperWorkflow = maintenanceWorkflows.reaper;
export const runTrackerAttachmentCleanup = maintenanceWorkflows.trackerCleanup;
export const runHubRetentionPurge = maintenanceWorkflows.hubRetentionPurge;
export const runStarlightKarmaRecap = maintenanceWorkflows.starlightKarmaRecap;
export const runSeaweedfsLifecycleEnforcer = maintenanceWorkflows.seaweedfs;
export const runPqKeyExchangeProbe = maintenanceWorkflows.pqKeyExchange;
export const runSiteHealthAudit = maintenanceWorkflows.siteHealthAudit;
export const runWebInsightsMonitor = maintenanceWorkflows.webInsightsMonitor;
export const runArtifactsCleanup = maintenanceWorkflows.artifactsCleanup;
export const runLinkRotScanWorkflow = linkRotScan.runLinkRotScanWorkflow;
export const runScheduleRehearsalWorkflow =
  (): Promise<ScheduleRehearsalResult> =>
    runScheduleRehearsalWorkflowImplementation();
export const runBunCacheGcWorkflow = (): Promise<void> =>
  runBunCacheGcWorkflowImplementation();
export const runUvCachePruneWorkflow = (): Promise<void> =>
  runUvCachePruneWorkflowImplementation();
export const runTrivyDbRefreshWorkflow = (): Promise<void> =>
  runTrivyDbRefreshWorkflowImplementation();
export const runTurboCacheCleanWorkflow = (): Promise<void> =>
  runTurboCacheCleanWorkflowImplementation();
export const runFreshRssSyncWorkflow = (): Promise<void> =>
  _runFreshRssSyncWorkflow();
export const runFeedsRefreshWorkflow = (): Promise<FeedsRefreshSummary> =>
  _runFeedsRefreshWorkflow();
export const runFlagInventorySync = (): Promise<FlagInventoryResult[]> =>
  _runFlagInventorySync();
export const generateDependencySummary = (
  daysBack = 7,
  reportTaskQueue?: string,
): Promise<void> => _generateDependencySummary(daysBack, reportTaskQueue);
export const runDnsAudit = (): Promise<void> => _runDnsAudit();
export const runDdnsSyncWorkflow = () => _runDdnsSyncWorkflow();
export const runGitBackupWorkflow = (reportTaskQueue?: string) =>
  _runGitBackupWorkflow(reportTaskQueue);
export const goodMorningPreheat = (): Promise<void> => _goodMorningPreheat();
export const goodMorningWakeUp = (): Promise<void> => _goodMorningWakeUp();
export const goodMorningGetUp = (): Promise<void> => _goodMorningGetUp();
export const goodNight = (): Promise<void> => _goodNight();
export const welcomeHome = (firstArrival = true): Promise<void> =>
  _welcomeHome(firstArrival);
export const leavingHome = (): Promise<void> => _leavingHome();
export const reconcileLock = (): Promise<void> => _reconcileLock();
export const reconcileClimate = (): Promise<void> => _reconcileClimate();
export const applyClimateSchedule = (): Promise<void> =>
  _applyClimateSchedule();
export const reconcileRoborock = (): Promise<void> => _reconcileRoborock();
export const petCareAlerts = (s: PetCareAlertsState = {}) => _petCareAlerts(s);
export const runLitterRobotMetricsPoll = () => _runLitterRobotMetricsPoll();
export const runVacuumIfNotHome = (): Promise<void> => _runVacuumIfNotHome();
export async function motionLight(room: MotionLightRoom): Promise<void> {
  return _motionLight(room);
}
export async function sleepMusic(input?: SleepAutomationInput): Promise<void> {
  return _sleepMusic(input);
}
export async function sleepAc(input?: SleepAutomationInput): Promise<void> {
  return _sleepAc(input);
}
export const runZfsMaintenanceWorkflow = () => _runZfsMaintenanceWorkflow();
export const runStormPlotReconciliationWorkflow = () => reconcileStormPlots();
export const runStormFountainReconciliationWorkflow = () => reconcileFountain();
export const stormSeasonalCalendar = seasonal.stormSeasonalCalendar;
export const runRwfRecordingArchiveWorkflow = () => archiveRwfRecordings();
export async function runBugsinkHousekeepingWorkflow(): Promise<void> {
  return _runBugsinkHousekeepingWorkflow();
}
export async function runScoutImageGcWorkflow(
  input: ScoutImageGcInput = {},
): Promise<ScoutImageGcResult> {
  return _runScoutImageGcWorkflow(input);
}
export async function runVeleroOrphanAuditWorkflow(): Promise<void> {
  return _runVeleroOrphanAuditWorkflow();
}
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
export async function runScoutLanePriorsWeeklyRefresh(
  input: LanePriorWorkflowInput,
  reportTaskQueue?: string,
): Promise<LanePriorRefreshResult> {
  return _runScoutLanePriorsWeeklyRefresh(input, reportTaskQueue);
}
export async function runScoutChampionMetaRefresh(
  input: ChampionMetaWorkflowInput,
): Promise<ChampionMetaRefreshResult> {
  return _runScoutChampionMetaRefresh(input);
}
export const runScoutTipRefresh = scoutTipRefresh.runScoutTipRefresh;
export const runScoutTipPatch = scoutTipRefresh.runScoutTipPatch;
export async function runLlmCatalogRefresh(): Promise<LlmCatalogRefreshResult> {
  return _runLlmCatalogRefresh();
}

export async function runHomelabCrdImportsRefresh(): Promise<HomelabCrdImportsRefreshResult> {
  return _runHomelabCrdImportsRefresh();
}

export async function runPokeemeraldDataRefresh(): Promise<PokeemeraldDataRefreshResult> {
  return _runPokeemeraldDataRefresh();
}

export async function runScoutShowcaseRefresh(): Promise<ScoutShowcaseRefreshResult> {
  return _runScoutShowcaseRefresh();
}

export async function runScoutQueueWindowsWatch(): Promise<ScoutQueueWindowsResult> {
  return _runScoutQueueWindowsWatch();
}

export async function runScoutSeasonRefreshWorkflow(
  input: ScoutSeasonRefreshInput = {},
): Promise<ScoutSeasonRefreshResult> {
  return _runScoutSeasonRefreshWorkflow(input);
}

export async function runHomelabAuditWorkflow(
  input: RunHomelabAuditWorkflowInput = {},
  reportTaskQueue?: string,
): Promise<void> {
  return _runHomelabAuditWorkflow(input, reportTaskQueue);
}

export async function monitorReportFreshness(): Promise<void> {
  return _monitorReportFreshness();
}

export async function deliverReportWorkflow(
  report: ReportEnvelopeV1,
): Promise<ReportDeliveryResult> {
  return _deliverReportWorkflow(report);
}

export async function agentTaskWorkflow(input: AgentTaskInput): Promise<void> {
  return _agentTaskWorkflow(input);
}

export async function cancelCiPipelinesWorkflow(
  input: CancelCiPipelinesInput,
): Promise<void> {
  return _cancelCiPipelinesWorkflow(input);
}

export async function checkPrMergeConflictsWorkflow(
  input: CheckPrMergeConflictsInput,
): Promise<void> {
  return _checkPrMergeConflictsWorkflow(input);
}

export async function pollWorkflowFailuresWorkflow(): Promise<PollWorkflowFailuresResult> {
  return _pollWorkflowFailuresWorkflow();
}

export async function runGlitterCorpusInventory(): Promise<InventoryResult> {
  return glitterCorpus.runGlitterCorpusInventory();
}

export async function runGlitterContextRefresh(
  input: GlitterContextRefreshInput = {},
): Promise<GlitterContextRefreshResult> {
  return _runGlitterContextRefresh(input);
}

export async function runGlitterContextAudit(
  input: GlitterContextAuditInput = {},
): Promise<GlitterContextAuditResult> {
  return _runGlitterContextAudit(input);
}

export async function runGlitterCorpusBackfill(
  input: glitterCorpus.GlitterCorpusBackfillInput,
): Promise<glitterCorpus.GlitterCorpusSnapshotResult> {
  return glitterCorpus.runGlitterCorpusBackfill(input);
}

export async function runGlitterCorpusChannelBackfill(
  input: glitterCorpus.GlitterCorpusChannelBackfillInput,
): Promise<ChannelStateResult> {
  return glitterCorpus.runGlitterCorpusChannelBackfill(input);
}
export async function runGlitterCorpusChannelOverlap(
  input: glitterCorpus.GlitterCorpusChannelOverlapInput,
): Promise<ChannelStateResult> {
  return glitterCorpus.runGlitterCorpusChannelOverlap(input);
}
export const runGlitterCorpusDaily = () =>
  glitterCorpus.runGlitterCorpusDaily();

export const runLlmBilledCostReconciliation = () =>
  _runLlmBilledCostReconciliation();
export const runExternalAccountMonitoring = () =>
  _runExternalAccountMonitoring();
export const runOpsSnapshot = opsSnapshot.runOpsSnapshot;
export const runBrimArchiveRefresh = () => brim.runBrimArchiveRefresh();
export const runAgentDeliverySync = () =>
  agentDeliverySync.runAgentDeliverySync();
export const runOpsCiDashboard = opsCiDashboard.runOpsCiDashboard;
export const runOpsCiDashboardTimings = opsCiDashboard.runOpsCiDashboardTimings;
export const runRenovateDeltaEnrichment = () => _runRenovateDeltaEnrichment();
export const runDailyRenovateRanking = renovate.runDailyRenovateRanking;
export const runRenovateBundleDispatch = renovate.runRenovateBundleDispatch;
export const runRenovateProposalCanary = renovate.runRenovateProposalCanary;
export async function runLlmArchiveIndex(
  input: LlmArchiveIndexWorkflowInput = {},
): Promise<SyncLlmArchiveIndexResult> {
  return _runLlmArchiveIndex(input);
}
export const runOpsDigest = opsSnapshot.runOpsDigest;
export const agentChatWorkflow = agentChat.agentChatWorkflow;
export const agentChatTurnReceiptWorkflow =
  agentChat.agentChatTurnReceiptWorkflow;
export const agentChatCatalogWorkflow = agentChat.agentChatCatalogWorkflow;
export const scheduledAgentChatTurnWorkflow =
  agentChat.scheduledAgentChatTurnWorkflow;
export const discordAgentChatWorkflow = agentChat.discordAgentChatWorkflow;
export const httpAgentChatWorkflow = agentChat.httpAgentChatWorkflow;
import * as codeReviewCoordinator from "./ci/code-review-coordinator.ts";
import * as prCodeReview from "./ci/pr-code-review.ts";
export const codeReviewCoordinatorWorkflow =
  codeReviewCoordinator.codeReviewCoordinatorWorkflow;
export const prCodeReviewWorkflow = prCodeReview.prCodeReviewWorkflow;
import * as delivery from "./delivery.ts";
export const {
  deliveryDeploymentWorkflow,
  deliveryDispatchWorkflow,
  deliveryWorkerRecoveryWorkflow,
  deliveryForumBaselineWorkflow,
  deliveryPlatformRecoveryWorkflow,
  deliveryHandoffWorkflow,
} = { ...delivery };
import * as analyticsWorkflows from "./infra/analytics.ts";
export const {
  runAnalyticsPinterestSyncWorkflow,
  runAnalyticsMaintenanceWorkflow,
  runStormDiscordInvitesSyncWorkflow,
} = { ...analyticsWorkflows };
import { reconcileStreambotPlaybackWorkflow as reconcileStreambot } from "./streambot/streambot.ts";
export const reconcileStreambotPlaybackWorkflow = () => reconcileStreambot();
import * as mediaWorkflows from "./media/exports.ts";
export const {
  reconcileMediaPlaybackWorkflow,
  refreshMediaQualityGuidesWorkflow,
  compareMediaPlexPresentationWorkflow,
  syncMediaPlexPresentationWorkflow,
  maintainMediaSubtitlesV1Workflow,
  maintainMediaSubtitleJobV1Workflow,
  rollbackMovieEditionV1Workflow,
  restoreMovieEditionV4Workflow,
  retainMovieEditionV4Workflow,
  observeMoviePlexHintV4Workflow,
  acquireMovieSubtitlesV4Workflow,
  reconcileMovieEditionV4Workflow,
  acquireMovieEditionV4Workflow,
  matchProviderFeedSourceWorkflow,
  matchSeriesPackFeedSourceWorkflow,
  prepareMediaHandoffWorkflow,
  applyMediaHandoffWorkflow,
  applyLibraryHandoffV3Workflow,
  prepareNativeArchiveWorkflow,
  applyNativeArchiveWorkflow,
  cleanupNativeArchiveWorkflow,
  prepareNativeQuarantineWorkflow,
  applyNativeQuarantineWorkflow,
  restoreNativeQuarantineWorkflow,
  prepareNativeRecoveryWorkflow,
  applyNativeRecoveryWorkflow,
  preparePlexExclusionWorkflow,
  executePlexExclusionWorkflow,
  recoverPlexExclusionWorkflow,
  reconcileMediaWorkflow,
  acquireMediaReleaseWorkflow,
  acquireMediaSubtitlesWorkflow,
  installMediaSubtitleWorkflow,
  cleanupMediaUpgradeWorkflow,
  maintainMediaTorrentWorkflow,
  retainMediaWorkflow,
  restoreMediaWorkflow,
  deliverMediaNotificationWorkflow,
  dispatchMediaOutboxWorkflow,
  sweepMediaWorkflow,
  expandMediaRequestWorkflow,
  refreshMediaCatalogWorkflow,
  expandCatalogRequestsWorkflow,
  prepareSubtitleReplacementWorkflow,
  applySubtitleReplacementWorkflow,
  reconcileSubtitleReplacementWorkflow,
  cleanupSubtitleReplacementWorkflow,
  observeMediaCapacityWorkflow,
  verifyLibraryPlexBindingWorkflow,
  reverifyPlexBindingWorkflow,
  observePlexEventHintWorkflow,
  prepareSeriesPackNativeCompensationV1Workflow,
  applySeriesPackNativeCompensationV1Workflow,
  compensateSeriesPackNativePublicationV1Workflow,
  publishSeriesPackNativeCompensationV1Workflow,
  prepareNativeCompensationWorkflow,
  applyNativeCompensationWorkflow,
  compensateNativePublicationWorkflow,
  publishCompensatedMediaWorkflow,
} = { ...mediaWorkflows };
