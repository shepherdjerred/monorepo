import { proxyActivities } from "@temporalio/workflow";
import type { SecurityAssessmentActivities } from "#activities/maintenance/vuln/security-assessment.ts";
import type { MainVulnScanResult } from "#shared/reports/main-vuln-scan-report.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const assessment = proxyActivities<SecurityAssessmentActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "25 minutes",
  heartbeatTimeout: "2 minutes",
  // A lost response may already have consumed inference budget.
  retry: { maximumAttempts: 1 },
});

export async function assessMainVulnerabilities(
  result: MainVulnScanResult,
  clusterInventoryUnavailable: boolean,
  suppressedFingerprints: string[] = [],
): Promise<void> {
  await assessment.assessMainVulnScan({
    result,
    clusterInventoryUnavailable,
    suppressedFingerprints,
  });
}
