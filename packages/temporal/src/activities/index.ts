import { fetcherActivities } from "./fetcher.ts";
import { depsSummaryActivities } from "./maintenance/deps-summary/deps-summary.ts";
import { dnsAuditActivities } from "./homelab/dns-audit.ts";
import { pqProbeActivities } from "./infra/pq-probe/activities.ts";
import { siteHealthActivities } from "./infra/site-health/activities.ts";
import { appleAscAuditActivities } from "./apple-asc-audit.ts";
import { webInsightsActivities } from "./infra/web-insights/activities.ts";
import { backblazeInventoryActivities } from "./infra/backblaze-inventory.ts";
import { haActivities } from "./ha.ts";
import { litterRobotMetricsActivities } from "./ha/litter-robot-metrics.ts";
import { petCareAlertActivities } from "./pet-care-alerts.ts";
import { homelabAuditActivities } from "./homelab/homelab-audit.ts";
import { homelabAuditCollectorActivities } from "./homelab/homelab-audit-collectors.ts";
import { agentTaskActivities } from "./agent/agent-task.ts";
import { zfsMaintenanceActivities } from "./homelab/zfs-maintenance.ts";
import { dataDragonActivities } from "./data-dragon/data-dragon.ts";
import { lanePriorActivities } from "./lane-prior-refresh.ts";
import { championMetaActivities } from "./scout/champion-meta-refresh.ts";
import { scoutTipRefreshActivities } from "./scout/tip-refresh.ts";
import { scoutSeasonRefreshActivities } from "./scout/scout-season-refresh.ts";
import { veleroOrphanAuditActivities } from "./homelab/velero-orphan-audit.ts";
import { outcomeActivities } from "./outcome.ts";
import { cancelCiPipelinesActivities } from "./cancel-ci-pipelines.ts";
import { checkPrMergeConflictsActivities } from "./maintenance/check-pr-merge-conflicts.ts";
import { llmCatalogRefreshActivities } from "./agent/llm-catalog-refresh.ts";
import { scoutImageGcActivities } from "./scout/scout-image-gc.ts";
import { homelabCrdImportsRefreshActivities } from "./homelab/homelab-crd-imports-refresh.ts";
import { pokeemeraldDataRefreshActivities } from "./dpp-pokeemerald-data-refresh.ts";
import { scoutShowcaseRefreshActivities } from "./scout/scout-showcase-refresh.ts";
import { scheduleRehearsalActivities } from "./scout/schedule-rehearsal.ts";
import { scoutQueueWindowsActivities } from "./scout/scout-queue-windows.ts";
import { discordArchiveActivities } from "./discord-archive/discord-archive.ts";
import { glitterContextRefreshActivities } from "./glitter/context/refresh/glitter-context-refresh.ts";
import { glitterContextAuditActivities } from "./glitter/context/audit/glitter-context-audit.ts";
import { weatherActivities } from "./weather.ts";
import { workflowFailureWatchActivities } from "./maintenance/workflow-failure/workflow-failure-watch-activity.ts";
import { maintenanceActivities } from "./maintenance/maintenance.ts";
import { mainVulnScanActivities } from "./maintenance/main-vuln-scan.ts";
import { clusterImageActivities } from "./maintenance/cluster-images.ts";
import { mainVulnRemediationActivities } from "./maintenance/main-vuln-remediation.ts";
import { mainVulnScanAlertActivities } from "./maintenance/main-vuln-scan-alerts.ts";
import { linkRotScanActivities } from "./maintenance/link-rot/link-rot-scan.ts";
import { linkRotRemediationActivities } from "./maintenance/link-rot/link-rot-remediation.ts";
import { linkRotScanAlertActivities } from "./maintenance/link-rot/link-rot-scan-alerts.ts";
import { reportDeliveryActivities } from "./reports/report-delivery.ts";
import { reportFreshnessActivities } from "./reports/report-freshness.ts";
import { ciWorkspaceReaperActivities } from "./maintenance/ci-workspace-reaper.ts";
import { ciWorkspaceGoldenActivities } from "./maintenance/ci-workspace-golden.ts";
import { ciWorkspaceGoldenRamActivities } from "./maintenance/ci-ram/ci-workspace-golden-ram.ts";
import { ciRamPoolTrimActivities } from "./maintenance/ci-ram/ci-ram-pool-trim.ts";
import { ciMaintenanceHealthActivities } from "./ops/ci-maintenance/ci-maintenance-health.ts";
import { feedsActivities } from "./maintenance/feeds/feeds.ts";
import { orangeActivities } from "./maintenance/orange/orange.ts";
import { flagInventoryActivities } from "./flag-inventory-sync.ts";
import { llmBilledCostActivities } from "./agent/llm-billed-cost.ts";
import { externalAccountActivities } from "./agent/external-accounts.ts";
import { opsActivities } from "./ops/ops-activities.ts";
import { agentDeliverySyncActivities } from "./ops/agents/delivery-sync.ts";
import { agentsDispatchActivities } from "./ops/agents/agents-dispatch.ts";
import { opsCiDashboardActivities } from "./ops/ci-dashboard/activities.ts";
import { ciBudgetAuditActivities } from "./ops/ci-budget-audit/activities.ts";
import { llmLedgerActivities } from "./ops/llm/gateway-ledger.ts";
import { renovateDeltaActivities } from "./ops/renovate-delta/renovate-delta.ts";
import { renovateAutomationActivities } from "./renovate/index.ts";
import { stormPlotActivities } from "./homelab/storm-plots.ts";
import { stormFountainActivities } from "./homelab/storm-seasonal-fountain.ts";
import { stormSeasonalWorldActivities } from "./homelab/storm-seasonal-world.ts";
import { stormSeasonalBroadcastActivities } from "./homelab/storm-seasonal-broadcast.ts";
import { stormSeasonalAnnouncementActivities } from "./infra/storm-seasonal-announcements.ts";
import { rwfRecordingArchiveActivities } from "./homelab/rwf/recording-archive.ts";
import { agentChatActivities } from "./agent/chat/run-agent-chat-turn.ts";
import { agentChatDispatchActivities } from "./agent/chat/dispatch-scheduled-turn.ts";
import { agentChatReceiptActivities } from "./agent/chat/turn-receipt.ts";
import { discordAgentChatActivities } from "./agent/chat/discord-ingress.ts";
import { httpAgentChatActivities } from "./agent/chat/http-ingress.ts";
import { preparePhotonCommand } from "./agent/photon/prepare.ts";
import { deliverPhotonResponse } from "./agent/photon/deliver.ts";
import { waitForPhotonCommand } from "./agent/photon/wait.ts";
import { woodpeckerRetentionActivities } from "./maintenance/woodpecker-retention.ts";
import { seaweedfsLifecycleActivities } from "./maintenance/seaweedfs-lifecycle/activities.ts";
import { deliveryArtifactRetentionActivities } from "./maintenance/delivery-artifact-retention/activities.ts";
import { ciMaintenanceActivities } from "./maintenance/ci-maintenance.ts";
import { ciExtendedVerifyActivities } from "./maintenance/ci-extended-verify/ci-extended-verify.ts";
import { ciExtendedVerifyEvidenceActivities } from "./maintenance/ci-extended-verify/evidence.ts";
import { ciExtendedVerifyReportActivities } from "./maintenance/ci-extended-verify/report.ts";
import { artifactsCleanupActivities } from "./maintenance/artifacts/artifacts-cleanup.ts";
import { containerFaultActivities } from "./maintenance/container-faults/container-faults.ts";
import { testEngineSummaryActivities } from "./maintenance/test-engine/summary-backfill.ts";
import { hubRetentionActivities } from "./maintenance/hub-retention.ts";
import { stormStaffRetentionActivities } from "./maintenance/storm-staff-retention.ts";
import { browserFreshnessActivities } from "./maintenance/browser/freshness.ts";
import { scheduleRerunActivities } from "./maintenance/schedule-reruns/activities.ts";
import { starlightKarmaRecapActivities } from "./maintenance/starlight-karma-recap.ts";
import { trackerAttachmentActivities } from "./maintenance/tracker-attachments.ts";
import { codeReviewActivities } from "./ci/code-review.ts";
import { bugsinkHousekeepingActivities } from "./bugsink.ts";
import { ddnsActivities } from "./infra/ddns.ts";
import { analyticsActivities } from "./infra/analytics/index.ts";
import { antispamActivities } from "./infra/antispam.ts";
import { gitBackupActivities } from "./repo/git-backup.ts";
import { monarchActivities } from "./monarch/monarch-export.ts";
import { financeActivities } from "./finance/index.ts";

export const homeActivities = {
  ...haActivities,
  ...litterRobotMetricsActivities,
  ...weatherActivities,
  ...outcomeActivities,
};

export const reportActivities = {
  ...reportDeliveryActivities,
  ...reportFreshnessActivities,
  ...workflowFailureWatchActivities,
  sendAgentTaskEmail: agentTaskActivities.sendAgentTaskEmail,
  sendAgentTaskFailureReport: agentTaskActivities.sendAgentTaskFailureReport,
  ...mainVulnScanAlertActivities,
  ...linkRotScanAlertActivities,
  ...petCareAlertActivities,
};

export const infraActivities = {
  ...analyticsActivities,
  ...antispamActivities,
  ...stormSeasonalAnnouncementActivities,
  ...bugsinkHousekeepingActivities,
  ...ddnsActivities,
  ...trackerAttachmentActivities,
  ...ciExtendedVerifyReportActivities,
  ...containerFaultActivities,
  ...hubRetentionActivities,
  ...stormStaffRetentionActivities,
  ...browserFreshnessActivities,
  ...starlightKarmaRecapActivities,
  ...artifactsCleanupActivities,
  ...woodpeckerRetentionActivities,
  ...seaweedfsLifecycleActivities,
  ...deliveryArtifactRetentionActivities,
  ...dnsAuditActivities,
  ...pqProbeActivities,
  ...siteHealthActivities,
  ...appleAscAuditActivities,
  ...webInsightsActivities,
  ...backblazeInventoryActivities,
  ...homelabAuditActivities,
  ...homelabAuditCollectorActivities,
  ...zfsMaintenanceActivities,
  ...veleroOrphanAuditActivities,
  ...homelabCrdImportsRefreshActivities,
  ...ciWorkspaceReaperActivities,
  ...ciWorkspaceGoldenActivities,
  ...ciWorkspaceGoldenRamActivities,
  ...ciRamPoolTrimActivities,
  ...agentDeliverySyncActivities,
  ...agentsDispatchActivities,
  ...llmLedgerActivities,
  ...renovateDeltaActivities,
  ...clusterImageActivities,
};

export const stormWorkerActivities = {
  ...stormPlotActivities,
  ...stormFountainActivities,
  ...stormSeasonalWorldActivities,
  ...stormSeasonalBroadcastActivities,
  ...rwfRecordingArchiveActivities,
};

export const opsWorkerActivities = {
  ...opsActivities,
  ...opsCiDashboardActivities,
  ...scheduleRerunActivities,
  ...ciBudgetAuditActivities,
  ...renovateDeltaActivities,
  ...ciMaintenanceHealthActivities,
};

export const repoActivities = {
  ...renovateAutomationActivities,
  ...gitBackupActivities,
  ...ciMaintenanceActivities,
  ...ciExtendedVerifyActivities,
  ...ciExtendedVerifyEvidenceActivities,
  ...fetcherActivities,
  ...depsSummaryActivities,
  ...linkRotRemediationActivities,
  ...mainVulnRemediationActivities,
  ...cancelCiPipelinesActivities,
  ...checkPrMergeConflictsActivities,
  ...llmCatalogRefreshActivities,
  ...pokeemeraldDataRefreshActivities,
  ...feedsActivities,
  ...orangeActivities,
  ...flagInventoryActivities,
};

export const agentChatDispatchWorkerActivities = {
  ...agentChatDispatchActivities,
};

export const agentChatReceiptWorkerActivities = {
  ...agentChatReceiptActivities,
};

export const codeReviewWorkerActivities = {
  ...codeReviewActivities,
};

export const scoutActivities = {
  ...testEngineSummaryActivities,
  ...dataDragonActivities,
  ...lanePriorActivities,
  ...championMetaActivities,
  ...scoutTipRefreshActivities,
  ...scoutSeasonRefreshActivities,
  ...scoutImageGcActivities,
  ...scoutShowcaseRefreshActivities,
  ...scoutQueueWindowsActivities,
  ...scheduleRehearsalActivities,
};

export const agentActivities = {
  ...agentTaskActivities,
  ...agentChatActivities,
};

export const discordArchiveWorkerActivities = {
  ...discordArchiveActivities,
};

export const glitterContextWorkerActivities = {
  ...glitterContextRefreshActivities,
  ...glitterContextAuditActivities,
};

export const maintenanceWorkerActivities = {
  ...maintenanceActivities,
  ...mainVulnScanActivities,
  ...linkRotScanActivities,
};
export const billingActivities = {
  ...llmBilledCostActivities,
  ...externalAccountActivities,
};

export const monarchWorkerActivities = {
  ...monarchActivities,
};

export const financeWorkerActivities = {
  ...financeActivities,
};

export const agentChatIngressActivities = {
  waitForPhotonCommand,
  ...discordAgentChatActivities,
  ...httpAgentChatActivities,
};
export const agentChatDeliveryActivities = {
  deliverDiscordAgentChatMessage:
    discordAgentChatActivities.deliverDiscordAgentChatMessage,
};

export const photonAgentChatActivities = {
  preparePhotonCommand,
  deliverPhotonResponse,
};
