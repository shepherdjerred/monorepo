import { assessMainVulnerabilities } from "./security-assessment.ts";
import {
  REPORT_DELIVERY_ACTIVITY_RETRY,
  REPORT_DELIVERY_ACTIVITY_START_TO_CLOSE_MS,
} from "#shared/reports/report-delivery-policy.ts";
import {
  ApplicationFailure,
  patched,
  proxyActivities,
} from "@temporalio/workflow";
import type { ClusterImageActivities } from "#activities/maintenance/cluster-images.ts";
import type { MainVulnScanActivities } from "#activities/maintenance/main-vuln-scan.ts";
import type { MainVulnRemediationActivities } from "#activities/maintenance/main-vuln-remediation.ts";
import type { MainVulnScanAlertActivities } from "#activities/maintenance/main-vuln-scan-alerts.ts";
import type { ReportDeliveryActivities } from "#activities/reports/report-delivery.ts";
import {
  buildMainVulnScanFailureReport,
  buildMainVulnScanReport,
  countCriticalVulnerabilities,
  mainVulnFindingFingerprint,
  type ClusterImageRef,
  type MainVulnScanResult,
} from "#shared/reports/main-vuln-scan-report.ts";
import type { ReportRemediationV1 } from "@shepherdjerred/ops-model/reports/report-envelope.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const RETRY = {
  maximumAttempts: 3,
  initialInterval: "1 minute" as const,
  backoffCoefficient: 2,
  maximumInterval: "10 minutes" as const,
};

// Cluster image inventory runs on INFRA, which holds the read-only cluster SA.
const { listRunningClusterImages } = proxyActivities<ClusterImageActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "5 minutes",
  heartbeatTimeout: "2 minutes",
  retry: RETRY,
});

// The scan runs on the maintenance queue: that worker mounts the warm Trivy DB
// PVC. Repo clone + fs scan + cached cluster image scans fit inside 30 minutes;
// heartbeats fire every 15s, so worker death surfaces quickly.
const { scanMainForVulnerabilities } = proxyActivities<MainVulnScanActivities>({
  taskQueue: TASK_QUEUES.MAINTENANCE,
  startToCloseTimeout: "30 minutes",
  heartbeatTimeout: "90 seconds",
  retry: RETRY,
});

// Plain review PR creation runs on REPO_AUTOMATION, which owns the OpenAI
// project credential and GitHub App installation credentials.
const { remediateMainVulnerabilities } =
  proxyActivities<MainVulnRemediationActivities>({
    taskQueue: TASK_QUEUES.REPO_AUTOMATION,
    startToCloseTimeout: "45 minutes",
    heartbeatTimeout: "90 seconds",
    retry: {
      maximumAttempts: 2,
      initialInterval: "1 minute",
      backoffCoefficient: 2,
      maximumInterval: "5 minutes",
    },
  });

// Delivery, Hub Security sync, and alert publication run on the reports worker:
// Mail API, report-state S3, OPS_DASHBOARD_URL, and ALERTMANAGER_URL
// deliberately never reach the maintenance pod.
const deliveryActivities = proxyActivities<ReportDeliveryActivities>({
  taskQueue: TASK_QUEUES.REPORTS,
  startToCloseTimeout: REPORT_DELIVERY_ACTIVITY_START_TO_CLOSE_MS,
  retry: REPORT_DELIVERY_ACTIVITY_RETRY,
});
const alertActivities = proxyActivities<MainVulnScanAlertActivities>({
  taskQueue: TASK_QUEUES.REPORTS,
  startToCloseTimeout: "5 minutes",
  heartbeatTimeout: "2 minutes",
  retry: RETRY,
});

function formatRemediationError(error: unknown): ReportRemediationV1 {
  const cause =
    error instanceof Error && error.cause instanceof Error
      ? error.cause.message
      : error instanceof Error
        ? error.message
        : String(error);
  return {
    outcome: "partial",
    changedFiles: [],
    summary: `Automated vulnerability remediation failed: ${cause}`.slice(
      0,
      500,
    ),
  };
}

function inventoryIncomplete(
  images: readonly ClusterImageRef[],
  result: MainVulnScanResult,
): boolean {
  return images.length === 0 || result.scannedImageCount !== images.length;
}

async function runDailyMainVulnScan(startedAt: string): Promise<void> {
  let clusterImages: ClusterImageRef[];
  let clusterInventoryUnavailable = false;
  try {
    clusterImages = await listRunningClusterImages();
  } catch {
    // Degrade gracefully to FS-only scanning if cluster inventory is unavailable,
    // while signaling incomplete image coverage so open image findings are preserved.
    clusterImages = [];
    clusterInventoryUnavailable = true;
  }

  let result: MainVulnScanResult;
  const triageOnly = patched("main-vuln-triage-only-v1");
  try {
    result = await scanMainForVulnerabilities({ clusterImages });
    if (triageOnly && result.exitCode !== 0)
      throw ApplicationFailure.nonRetryable(
        `Trivy filesystem scan failed with exit code ${String(result.exitCode)}`,
        "TrivyScanFailed",
      );
  } catch (error) {
    await deliveryActivities.deliverActivityReport(
      buildMainVulnScanFailureReport(
        startedAt,
        new Date().toISOString(),
        error,
      ),
    );
    throw error;
  }

  if (triageOnly && inventoryIncomplete(clusterImages, result)) {
    clusterInventoryUnavailable = true;
  }
  const syncResult = await alertActivities.syncMainVulnFindingsToHubSecurity({
    result,
    clusterInventoryUnavailable,
  });

  if (triageOnly) {
    const coverageIncomplete =
      clusterInventoryUnavailable || (result.warnings?.length ?? 0) > 0;
    await Promise.all([
      alertActivities.archiveMainVulnScan({
        startedAt,
        result,
        clusterInventoryUnavailable,
        suppressedFingerprints: syncResult.suppressedFingerprints,
      }),
      alertActivities.publishMainVulnScanAlerts({
        criticalCount: syncResult.activeCriticalCount,
        repoSha: result.repoSha,
        ...(coverageIncomplete ? { coverageIncomplete } : {}),
      }),
    ]);
    await assessMainVulnerabilities(
      result,
      clusterInventoryUnavailable,
      syncResult.suppressedFingerprints,
    );
    await alertActivities.publishSecurityReviewAlert();
    return;
  }

  // Legacy replay path, prior to read-only triage.
  const suppressedSet = new Set(syncResult.suppressedFingerprints);
  const activeFsVulnerabilities = result.vulnerabilities.filter(
    (vulnerability) =>
      vulnerability.source !== "image" &&
      !suppressedSet.has(mainVulnFindingFingerprint(vulnerability)),
  );
  const hasFixableFsVulnerability = activeFsVulnerabilities.some(
    (vulnerability) => vulnerability.fixedVersion !== undefined,
  );

  let remediation: ReportRemediationV1 | undefined;
  if (hasFixableFsVulnerability) {
    try {
      remediation = await remediateMainVulnerabilities({
        ...result,
        vulnerabilities: activeFsVulnerabilities,
      });
    } catch (error) {
      remediation = formatRemediationError(error);
    }
  }

  // Suppress report email when active CRITICAL findings exist so Alertmanager
  // owns the single CRITICAL email without duplicate notifications.
  if (syncResult.activeCriticalCount === 0) {
    await deliveryActivities.deliverActivityReport(
      buildMainVulnScanReport(startedAt, result, remediation),
    );
  }

  await alertActivities.publishMainVulnScanAlerts({
    criticalCount: syncResult.activeCriticalCount,
    repoSha: result.repoSha,
  });
}

/**
 * Daily Trivy HIGH/CRITICAL scan of current `main` and running cluster images.
 *
 * Archive observations in Reports. Only assessment may promote curated findings.
 * Retain previous remediation commands exclusively for replay.
 */
export async function runMainVulnScanWorkflow(): Promise<void> {
  const startedAt = new Date().toISOString();

  if (patched("main-vuln-scan-daily-v1")) {
    await runDailyMainVulnScan(startedAt);
    return;
  }

  // Legacy replay path for executions started before `main-vuln-scan-daily-v1`.
  let result: MainVulnScanResult;
  try {
    result = await scanMainForVulnerabilities();
  } catch (error) {
    await deliveryActivities.deliverActivityReport(
      buildMainVulnScanFailureReport(
        startedAt,
        new Date().toISOString(),
        error,
      ),
    );
    throw error;
  }

  const hasFixableVulnerability = result.vulnerabilities.some(
    (vulnerability) => vulnerability.fixedVersion !== undefined,
  );
  let remediation: ReportRemediationV1 | undefined;
  if (hasFixableVulnerability && patched("main-vuln-remediation-v1")) {
    try {
      remediation = await remediateMainVulnerabilities(result);
    } catch (error) {
      remediation = formatRemediationError(error);
    }
  }

  await deliveryActivities.deliverActivityReport(
    buildMainVulnScanReport(startedAt, result, remediation),
  );
  await alertActivities.publishMainVulnScanAlerts({
    criticalCount: countCriticalVulnerabilities(result),
    repoSha: result.repoSha,
  });
}
