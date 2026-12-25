import {
  REPORT_DELIVERY_ACTIVITY_RETRY,
  REPORT_DELIVERY_ACTIVITY_START_TO_CLOSE_MS,
} from "#shared/reports/report-delivery-policy.ts";
import { patched, proxyActivities } from "@temporalio/workflow";
import type { MainVulnScanActivities } from "#activities/maintenance/main-vuln-scan.ts";
import type { MainVulnRemediationActivities } from "#activities/maintenance/main-vuln-remediation.ts";
import type { MainVulnScanAlertActivities } from "#activities/maintenance/main-vuln-scan-alerts.ts";
import type { ReportDeliveryActivities } from "#activities/reports/report-delivery.ts";
import {
  buildMainVulnScanFailureReport,
  buildMainVulnScanReport,
  countCriticalVulnerabilities,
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

// The scan runs on the workflow's own (maintenance) queue: that worker mounts
// the warm Trivy DB PVC. Clone + scan of the repo fits well inside 20 minutes;
// heartbeats fire every 15s, so worker death surfaces quickly.
const { scanMainForVulnerabilities } = proxyActivities<MainVulnScanActivities>({
  taskQueue: TASK_QUEUES.MAINTENANCE,
  startToCloseTimeout: "20 minutes",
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

// Delivery and alert publication run on the reports worker: Mail API,
// report-state S3, and ALERTMANAGER_URL deliberately never reach the
// maintenance pod.
const deliveryActivities = proxyActivities<ReportDeliveryActivities>({
  taskQueue: TASK_QUEUES.REPORTS,
  startToCloseTimeout: REPORT_DELIVERY_ACTIVITY_START_TO_CLOSE_MS,
  retry: REPORT_DELIVERY_ACTIVITY_RETRY,
});
const alertActivities = proxyActivities<MainVulnScanAlertActivities>({
  taskQueue: TASK_QUEUES.REPORTS,
  startToCloseTimeout: "1 minute",
  retry: RETRY,
});

/**
 * Weekly Trivy HIGH/CRITICAL scan of current `main`.
 *
 * Policy: the report email is delivered on every run; Alertmanager receives
 * exactly one fire/resolve occurrence per run — firing only while at least one
 * CRITICAL finding exists, resolving as soon as a run comes back clean.
 */
export async function runMainVulnScanWorkflow(): Promise<void> {
  const startedAt = new Date().toISOString();
  // Only a clone/scan failure produces the failure report. Wrapping the
  // delivery and alert calls too would let an Alertmanager outage — after the
  // scan completed and its results were already emailed — send a second
  // report claiming the scan failed, publishing contradictory receipts for one
  // run. A publication failure instead fails the workflow, which
  // `temporal-failure-watch` turns into its own occurrence.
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
      const cause =
        error instanceof Error && error.cause instanceof Error
          ? error.cause.message
          : error instanceof Error
            ? error.message
            : String(error);
      remediation = {
        outcome: "partial",
        changedFiles: [],
        summary: `Automated vulnerability remediation failed: ${cause}`.slice(
          0,
          500,
        ),
      };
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
