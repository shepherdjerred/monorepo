import { proxyActivities } from "@temporalio/workflow";
import type {
  AppleAscAuditActivities,
  AppleAscAuditReport,
} from "#activities/apple-asc-audit.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

// One Activity authenticates with App Store Connect via a short-lived ES256
// JWT, fetches certificates, profiles, and Bundle ID capabilities, updates the
// `apple_*` Prometheus gauges on the infra worker, and pushes/resolves the
// `AppleAscBundleIdDrift` Alertmanager alert.
const { auditAppleAsc } = proxyActivities<AppleAscAuditActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "3 minutes",
  retry: {
    maximumAttempts: 3,
    initialInterval: "30 seconds",
    backoffCoefficient: 2,
  },
});

/**
 * Audit App Store Connect certificates, provisioning profiles, and Bundle ID /
 * capability drift against `packages/homelab/src/apple-apps.json`.
 */
export async function runAppleAscAudit(): Promise<AppleAscAuditReport> {
  return auditAppleAsc();
}
