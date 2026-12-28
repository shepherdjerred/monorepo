import * as hostMaintenance from "#workflows/maintenance.ts";
import * as ciWorkspaceReaper from "#workflows/ci/ci-workspace-reaper.ts";
import * as pqKeyExchangeProbe from "#workflows/homelab/pq-key-exchange-probe.ts";
import * as siteHealthAuditWorkflow from "#workflows/homelab/site-health-audit.ts";
import * as appleAscAuditWorkflow from "#workflows/apple/apple-asc-audit.ts";
import * as webInsightsMonitorWorkflow from "#workflows/homelab/web-insights-monitor.ts";
import * as backblazeInventoryWorkflow from "#workflows/homelab/backblaze-inventory.ts";
import * as seaweedfsLifecycle from "#workflows/maintenance/seaweedfs-lifecycle.ts";
import * as deliveryArtifactRetentionWorkflow from "#workflows/maintenance/delivery-artifact-retention.ts";
import * as artifactsCleanupWorkflow from "#workflows/maintenance/artifacts-cleanup.ts";
import * as containerFaultWatchWorkflow from "#workflows/maintenance/container-fault-watch.ts";
import * as hubRetentionWorkflow from "#workflows/maintenance/hub-retention.ts";
import * as stormStaffRetentionWorkflow from "#workflows/maintenance/storm-staff-retention.ts";
import * as browserFreshnessWorkflow from "#workflows/maintenance/browser-freshness.ts";
import * as scheduleRerunsWorkflow from "#workflows/maintenance/schedule-reruns.ts";
import * as starlightKarmaRecapWorkflow from "#workflows/maintenance/starlight-karma-recap.ts";
import * as testEngineBackfill from "#workflows/maintenance/test-engine-backfill.ts";
import * as trackerAttachments from "#workflows/maintenance/tracker-attachments.ts";

export const uvCachePrune = hostMaintenance.runUvCachePruneWorkflow;
export const reaper = ciWorkspaceReaper.runCiWorkspaceReaperWorkflow;
export const pqKeyExchange = pqKeyExchangeProbe.runPqKeyExchangeProbe;
export const siteHealthAudit = siteHealthAuditWorkflow.runSiteHealthAudit;
export const appleAscAudit = appleAscAuditWorkflow.runAppleAscAudit;
export const webInsightsMonitor =
  webInsightsMonitorWorkflow.runWebInsightsMonitor;
export const cloudflareR2Usage = () =>
  webInsightsMonitorWorkflow.runCloudflareR2Usage();
export const backblazeInventory = (
  group: Parameters<typeof backblazeInventoryWorkflow.runBackblazeInventory>[0],
) => backblazeInventoryWorkflow.runBackblazeInventory(group);
export const artifactsCleanup = artifactsCleanupWorkflow.runArtifactsCleanup;
export const scheduleReruns = scheduleRerunsWorkflow.runScheduleReruns;
export const containerFaultWatch =
  containerFaultWatchWorkflow.runContainerFaultWatch;
export const hubRetentionPurge = hubRetentionWorkflow.runHubRetentionPurge;
export const stormStaffRetention =
  stormStaffRetentionWorkflow.runStormStaffRetention;
export const browserFreshness =
  browserFreshnessWorkflow.runBrowserFreshnessCheck;
export const starlightKarmaRecap =
  starlightKarmaRecapWorkflow.runStarlightKarmaRecap;
export const testEngine = testEngineBackfill.runTestEngineBackfill;
export const trackerCleanup = trackerAttachments.runTrackerAttachmentCleanup;
export const seaweedfs = seaweedfsLifecycle.runSeaweedfsLifecycleEnforcer;
export const retention =
  deliveryArtifactRetentionWorkflow.runDeliveryArtifactRetention;
