import { describe, test, expect } from "vitest";
import { SCHEDULES } from "#schedules/schedule-definitions.ts";
import {
  durationToMs,
  ONE_MINUTE,
  ONE_HOUR,
} from "./schedule-duration.test-support.ts";

// List every scheduled workflow in WORKFLOW_MAX_SLEEP_MS or
// WORKFLOWS_WITHOUT_LONG_SLEEPS. Update the maximum total sleep in milliseconds
// whenever a Workflow sleep changes. The execution timeout must cover that sum
// plus slack. On 2026-05-08 goodMorningEarly timed out after 30 minutes during
// a 60-minute bathroom heat sleep.
const WORKFLOW_MAX_SLEEP_MS: Record<string, number> = {
  // New preheat runs sleep 8 × 15m (120 minutes) after floor-preheat-120m.
  // Replays recorded before that patch still sleep 13 × 15m (195 minutes).
  // The schedule timeout has to cover the longer path; 240 minutes still does.
  goodMorningPreheat: 195 * ONE_MINUTE,
  // wake-up: ~30 sec of media ramp + MORNING_HEAT_DURATION (60 minutes) heat hold
  goodMorningWakeUp: 60 * ONE_MINUTE,
  // get-up: ~5 sec sleep between volume ramps; <1m total
  goodMorningGetUp: ONE_MINUTE,
  // run-vacuum: verifyState delaySeconds=180 + 3 inter-attempt retry sleeps.
  // Activity time and retries are covered by SLACK_MS below.
  runVacuumIfNotHome: 7 * ONE_MINUTE,
  // nightly extended verify: up to 6 × 10m deferrals behind a CI canary, a 1m
  // read-back after an ambiguous write, then 2m polls until the pipeline ends
  // or the Workflow's 5h deadline (one poll may start just before it).
  runCiExtendedVerifyWorkflow: 6 * ONE_HOUR + 3 * ONE_MINUTE,
  scanStormWeeklyNews: 48 * ONE_HOUR,
  // Two waits of 20m while the Minecraft server is away.
  runStormMapPictures: 40 * ONE_MINUTE,
};

// Escape hatch for a long-sleeping workflow that deliberately runs without a
// chain-wide execution timeout. Adding an exception requires an explicit rationale.
const WORKFLOWS_WITHOUT_EXECUTION_TIMEOUT = new Set<string>();

const WORKFLOWS_WITHOUT_LONG_SLEEPS = new Set([
  "runStormRedditOutreach",
  "dispatchStormPromotion",
  "reportStormPromotion",
  "publishStormWeeklyNews",
  "deliveryDispatchWorkflow",
  "deliveryHousekeepingWorkflow",
  "maintainStormForumWorkflow",
  "fetchSkillCappedManifest",
  "runFeedsRefreshWorkflow",
  "runOrangeRankSnapshotWorkflow",
  "runFlagInventorySync",
  "runLlmBilledCostReconciliation",
  // Fans out one bounded collector Activity per source in parallel, then one
  // publish Activity. No workflow-level sleeps; Activity timeouts and retry
  // budgets fit inside the five-minute execution timeout.
  "runOpsSnapshot",
  "runOpsCiDashboard",
  "runOpsCiDashboardTimings",
  "runCiBudgetAuditWorkflow",
  // Awaits a single triggerOpsDigest Activity; the dashboard renders and
  // sends. No workflow-level sleeps.
  "runOpsDigest",
  // Awaits a single bounded enrichRenovateVersionDeltas Activity on the ops
  // queue. No workflow-level sleeps.
  "runRenovateDeltaEnrichment",
  "runDailyRenovateRanking",
  "runWeeklyRenovateSweepReminder",
  "runRenovateBundleDispatch",
  "runAnthropicBatchReconciliation",
  // At most 100 sequential page Activities; no Workflow-level sleeps.
  "runLlmBudgetTotalsCheck",
  "runLlmPriceBackfill",
  // Awaits one bounded Activity without Workflow-level sleeps.
  "dispatchSupportGitHubReply",
  // These workflows await one direct maintenance activity; the activity
  // timeout and retry policy are the relevant execution budget.
  "runBunCacheGcWorkflow",
  "runKometaWorkflow",
  "runUvCachePruneWorkflow",
  "runTrivyDbRefreshWorkflow",
  "runMainVulnScanWorkflow",
  "runLinkRotScanWorkflow",
  "runTurboCacheCleanWorkflow",
  // One bounded list-and-delete Activity on the infra queue.
  "runCiWorkspaceReaperWorkflow",
  "runTrackerAttachmentCleanup",
  // One bounded pod listing; no Workflow-level sleeps.
  "runContainerFaultWatch",
  "runHubRetentionPurge",
  "runStormStaffRetention",
  "runBrowserFreshnessCheck",
  "runMergeTick",
  "runStarlightKarmaRecap",
  // Chunked sweep Activities on the infra queue; no Workflow-level sleeps.
  "runSeaweedfsLifecycleEnforcer",
  // One listing Activity, then bounded delete batches on the infra queue; no
  // Workflow-level sleeps.
  "runDeliveryArtifactRetention",
  // On the ops queue: one bounded read Activity, then one single-attempt trigger Activity per
  // schedule due a rerun. No Workflow-level sleeps.
  "runScheduleReruns",
  // One bounded cleanup Activity per pass on the infra queue, at most ten
  // passes. No workflow-level sleeps.
  "runArtifactsCleanup",
  // Awaits one scan activity (clone + trivy fs) then report delivery and the
  // Alertmanager publish. No workflow-level sleeps; each activity carries its
  // own startToCloseTimeout + retry budget.
  "runMainVulnScanWorkflow",
  // Same shape as runMainVulnScanWorkflow: one lychee scan activity, then
  // report delivery and the Alertmanager publish. No workflow-level sleeps.
  "runLinkRotScanWorkflow",
  "monitorReportFreshness",
  "generateDependencySummary",
  "runDnsAudit",
  "runPqKeyExchangeProbe",
  "runSiteHealthAudit",
  "runWebInsightsMonitor",
  "runCloudflareR2Usage",
  "runBackblazeInventory",
  "runDdnsSyncWorkflow",
  // One bounded internal maintenance Activity on the infra queue.
  "runAnalyticsMaintenanceWorkflow",
  // One bounded Pinterest Ads v5 sync Activity on the infra queue.
  "runAnalyticsPinterestSyncWorkflow",
  // One bounded internal reconcile/maintenance Activity on the infra queue.
  "runAntispamReconcileWorkflow",
  "runAntispamDailyMaintenanceWorkflow",
  // One bounded Storm Discord invite snapshot Activity on the infra queue.
  "runStormDiscordInvitesSyncWorkflow",
  "runGitBackupWorkflow",
  "runHomelabAuditWorkflow",
  "runScoutDataDragonVersionCheck",
  "runScoutDataDragonWeeklyRefresh",
  "runScoutLanePriorsWeeklyRefresh",
  // Awaits a single refreshChampionMeta activity (clone + install + paced
  // meta API reads + PR on drift). No workflow-level sleeps.
  "runScoutChampionMetaRefresh",
  "runScoutTipRefresh",
  // Clones the monorepo, runs the deterministic catalog cross-check, opens a
  // PR on drift. No long sleeps of its own — the single refreshLlmCatalog
  // activity carries its own startToCloseTimeout + retry budget.
  "runLlmCatalogRefresh",
  // Awaits a single refreshHomelabCrdImports activity (clone + cdk8s imports
  // + PR on drift). No workflow-level sleeps; the activity carries its own
  // startToCloseTimeout + retry budget.
  "runHomelabCrdImportsRefresh",
  // Awaits a single refreshPokeemeraldData activity (clone + four raw
  // fetches + PR on drift). No workflow-level sleeps; the activity carries
  // its own startToCloseTimeout + retry budget.
  "runPokeemeraldDataRefresh",
  // Awaits a single refreshScoutShowcase activity (clone + scout install +
  // S3 downloads + PR on drift). No workflow-level sleeps; the activity
  // carries its own startToCloseTimeout + retry budget.
  "runScoutShowcaseRefresh",
  "runScoutQueueWindowsWatch",
  "runScoutSeasonRefreshWorkflow",
  "runZfsMaintenanceWorkflow",
  // Reset sleeps while polling the backup and Job only inside its heartbeat
  // Activity; the Workflow awaits that one bounded Activity.
  "runMiningWorldResetWorkflow",
  "runStormPlotReconciliationWorkflow",
  "runStormFountainReconciliationWorkflow",
  "runStormSeasonalWorldReconciliationWorkflow",
  "stormSeasonalCalendar",
  "runRwfRecordingArchiveWorkflow",
  // Awaits a single pruneScoutImages activity (list+delete). No workflow-level
  // sleeps; the activity carries its own startToCloseTimeout + retry budget.
  "runScoutImageGcWorkflow",
  "runVeleroOrphanAuditWorkflow",
  // Bounded inventory and log-retention Activities; no Workflow-level sleeps.
  "runWoodpeckerLogRetention",
  // One bounded signalWithStart Activity; durable coordination is separate.
  "runCiMaintenanceTick",
  "syncGolinks",
  "runDiscordArchiveDaily",
  "runGlitterContextRefresh",
  // Awaits a single pollWorkflowFailures activity (visibility list + per-
  // execution result() calls + one Alertmanager POST). No workflow-level
  // sleeps; the activity carries its own startToCloseTimeout + retry budget.
  "pollWorkflowFailuresWorkflow",
  // Scout's schedule entrypoints delegate immediately to queue-specific
  // activities or child workflows. Their activity retry budgets are bounded
  // independently; none sleeps inside Workflow code.
  "scoutPrematchDiscoveryWorkflow",
  "scoutPostMatchDiscoveryWorkflow",
  "scoutIngestionReconciliationWorkflow",
  "scoutParticipantCrawlWorkflow",
  // Repeats one bounded delete-batch Activity (at most 50 times per run) while
  // batches come back full; no Workflow-level sleeps.
  "scoutCrawlFrontierPruneWorkflow",
  // Repeats one bounded batch Activity (at most 20 times per run) while batches
  // come back full; no Workflow-level sleeps.
  "scoutRankRefreshWorkflow",
  "scoutPipelineReconciliationWorkflow",
  "scoutBackgroundJobWorkflow",
  "scoutReportScheduleReconcilerWorkflow",
  "scoutReportLakeWorkflow",
  // Awaits a single rehearseScheduleBotClone activity (clone + root install +
  // prettier + Data Dragon snapshot refresh in a scratch tree). No
  // workflow-level sleeps; the activity carries its own startToCloseTimeout
  // and heartbeat budget.
  "runScheduleRehearsalWorkflow",
  // One bounded report-delivery Activity; no Workflow-level sleeps.
  "runDailyNotificationCanary",
  // One bounded reconciliation Activity; no Workflow-level sleeps.
  "reconcileStreambotPlaybackWorkflow",
  // One bounded listing-refresh Activity; no Workflow-level sleeps.
  "refreshStreambotSportsListingsWorkflow",
  // Network mount observation followed by conditional Files sampling; neither
  // branch starts a child Workflow or waits on a Workflow timer.
  "observeMediaCapacityWorkflow",
  // One disk listing followed by one database pass; no Workflow-level sleeps.
  "scanMediaLibraryWorkflow",
  // One bounded handover pass; no Workflow-level sleeps.
  "handOverLegacyTitlesWorkflow",
  // Two bounded checks side by side; no Workflow-level sleeps.
  "checkMediaLinksWorkflow",
  // Two bounded Network Activities; neither starts a child or Workflow timer.
  "reconcileMediaPlaybackWorkflow",
  // One bounded guide-refresh Activity; no Workflow-level sleeps.
  "refreshMediaQualityGuidesWorkflow",
  "compareMediaPlexPresentationWorkflow",
  // Starts independent durable jobs without joining their polling or native
  // effects; page continuation and child-start acknowledgement add no timers.
  "maintainMediaSubtitlesV1Workflow",
  // One outbox-dispatch Activity; dispatched operations run independently.
  "dispatchMediaOutboxWorkflow",
  // At most 20 page Activities per run, then return or continue-as-new. No
  // Workflow timers; continue-as-new retains the chain execution timeout.
  "sweepMediaWorkflow",
  // Reads presence and scheduled rooms, with weather for whole-home runs.
  // Weather and Home Assistant retries stay inside activity budgets.
  "applyClimateSchedule",
  // Awaits one bounded HA + Whisker LR5 poll Activity on temporal-home-worker;
  // no Workflow-level sleeps.
  "runLitterRobotMetricsPoll",
  // One bounded Delivery -> Agents reconciliation + stale sweep Activity; no Workflow-level sleeps.
  "runAgentDeliverySync",
  // One bounded Agents dispatch.tick Activity on the infra queue; no Workflow-level sleeps.
  "runAgentsDispatchTickWorkflow",
  // Single billing-queue Activity polling Anti-Captcha balance and AirVPN userinfo.
  "runExternalAccountMonitoring",
  // Single infra-queue Activity auditing App Store Connect certificates, profiles, and Bundle IDs.
  "runAppleAscAudit",
  // Single monarch-queue Activity fetching Monarch Money exports and persisting them to SeaweedFS S3.
  "runMonarchExportWorkflow",
  // Both Finance schedules page through the mailbox using Activities without Workflow sleeps.
  "financeDailyPipelineWorkflow",
  "mailboxSafetySweepWorkflow",
  // One capture Activity, then one prune Activity; no Workflow-level sleeps.
  "runEtcdSnapshotWorkflow",
  // One bounded backup Activity on the repo queue.
  "runIrisBackupWorkflow",
]);

const SLACK_MS = 5 * ONE_MINUTE;

describe("schedule timeout vs workflow sleep", () => {
  test.each(SCHEDULES)(
    "$id timeout exceeds known sleeps + slack",
    (schedule) => {
      const maxSleep = WORKFLOW_MAX_SLEEP_MS[schedule.workflowType];
      if (maxSleep === undefined) {
        expect(WORKFLOWS_WITHOUT_LONG_SLEEPS).toContain(schedule.workflowType);
        return;
      }
      if (schedule.workflowExecutionTimeout === undefined) {
        if (WORKFLOWS_WITHOUT_EXECUTION_TIMEOUT.has(schedule.workflowType)) {
          return;
        }
        throw new Error(
          `${schedule.id}: workflowExecutionTimeout is unset but workflow ${schedule.workflowType} sleeps up to ${String(maxSleep)}ms`,
        );
      }
      const timeoutMs = durationToMs(schedule.workflowExecutionTimeout);
      const required = maxSleep + SLACK_MS;
      expect(timeoutMs).toBeGreaterThanOrEqual(required);
    },
  );
});

describe("durationToMs parser", () => {
  test("parses standard formats", () => {
    expect(durationToMs("5 minutes")).toBe(5 * ONE_MINUTE);
    expect(durationToMs("75 minutes")).toBe(75 * ONE_MINUTE);
    expect(durationToMs("3 hours")).toBe(3 * ONE_HOUR);
    expect(durationToMs("30 seconds")).toBe(30 * 1000);
    expect(durationToMs("1 minute")).toBe(ONE_MINUTE);
  });

  test("treats numbers as milliseconds", () => {
    expect(durationToMs(60_000)).toBe(60_000);
  });
});
