import { ApplicationFailure } from "@temporalio/common";
import { describe, expect, it } from "vitest";
import {
  countCriticalVulnerabilities,
  type ClusterImageRef,
  type MainVulnScanResult,
  type SyncMainVulnFindingsInput,
  type SyncMainVulnFindingsResult,
} from "#shared/reports/main-vuln-scan-report.ts";
import type { ReportRemediationV1 } from "@shepherdjerred/ops-model/reports/report-envelope.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { runMainVulnScanWorkflow } from "./main-vuln-scan.ts";
import * as scannerTest from "#workflows/scanner-workflow-test-support.ts";

const REPO_SHA = "d9ea9584e0123456789abcdef0123456789abcde";

const getTestEnv = scannerTest.setupScannerWorkflowTestEnvironment();

function scanResult(
  vulnerabilities: MainVulnScanResult["vulnerabilities"],
): MainVulnScanResult {
  return {
    observedAt: "2026-08-23T12:00:00.000Z",
    repoSha: REPO_SHA,
    command: "trivy fs --format json .",
    exitCode: 0,
    vulnerabilities,
    excerpt: "fixture",
  };
}

const CRITICAL_VULNERABILITY = {
  vulnerabilityId: "CVE-2026-1234",
  pkgName: "left-pad",
  installedVersion: "1.3.0",
  severity: "CRITICAL" as const,
  target: "bun.lock",
  source: "fs" as const,
};

const FIXABLE_CRITICAL_VULNERABILITY = {
  ...CRITICAL_VULNERABILITY,
  fixedVersion: "1.3.1",
};

const FIXABLE_HIGH_VULNERABILITY = {
  vulnerabilityId: "CVE-2026-5678",
  pkgName: "chalk",
  installedVersion: "5.0.0",
  fixedVersion: "5.0.1",
  severity: "HIGH" as const,
  target: "bun.lock",
  source: "fs" as const,
};

async function runWorkflow(
  overrides: {
    listClusterImages?: () => Promise<ClusterImageRef[]>;
    scan?: (input?: {
      readonly clusterImages?: readonly ClusterImageRef[];
    }) => Promise<MainVulnScanResult>;
    syncHubSecurity?: (
      input: SyncMainVulnFindingsInput,
    ) => Promise<SyncMainVulnFindingsResult>;
    remediate?: (input: MainVulnScanResult) => Promise<ReportRemediationV1>;
    publish?: () => Promise<void>;
  },
  vulnerabilities: MainVulnScanResult["vulnerabilities"] = [],
  options: { workflowId?: string } = {},
): Promise<{ harness: scannerTest.ScannerWorkflowHarness; failure: unknown }> {
  const harness = scannerTest.createScannerWorkflowHarness();
  const workflowId =
    options.workflowId ?? `test-main-vuln-scan-${crypto.randomUUID()}`;
  const failure = await scannerTest.runScannerWorkflow(getTestEnv(), {
    workflow: runMainVulnScanWorkflow,
    workflowId,
    taskQueue: TASK_QUEUES.MAINTENANCE,
    workers: [
      {
        taskQueue: TASK_QUEUES.INFRA,
        activities: {
          listRunningClusterImages:
            overrides.listClusterImages ?? (async () => []),
        },
      },
      {
        taskQueue: TASK_QUEUES.REPORTS,
        activities: {
          deliverActivityReport: scannerTest.deliverScannerReport(harness),
          syncMainVulnFindingsToHubSecurity:
            overrides.syncHubSecurity ??
            (async (input: SyncMainVulnFindingsInput) => ({
              activeCriticalCount: countCriticalVulnerabilities(input.result),
              suppressedCriticalCount: 0,
              syncedCount: input.result.vulnerabilities.length,
              suppressedFingerprints: [],
              hubSynced: true,
            })),
          publishMainVulnScanAlerts: scannerTest.publishScannerAlert(
            harness,
            overrides.publish,
          ),
        },
      },
      {
        taskQueue: TASK_QUEUES.REPO_AUTOMATION,
        activities: {
          remediateMainVulnerabilities:
            overrides.remediate ??
            (async () => ({
              outcome: "no-changes" as const,
              changedFiles: [],
              resolvedCount: 0,
              unresolvedCount: 1,
              summary: "No upgrade verified.",
            })),
        },
      },
      {
        taskQueue: TASK_QUEUES.MAINTENANCE,
        activities: {
          scanMainForVulnerabilities:
            overrides.scan ?? (async () => scanResult(vulnerabilities)),
        },
        runsWorkflow: true,
      },
    ],
  });
  return { harness, failure };
}

describe("runMainVulnScanWorkflow", () => {
  it("delivers one clear report and resolves the alert on a clean scan", async () => {
    const { harness, failure } = await runWorkflow({});
    expect(failure).toBeUndefined();
    scannerTest.expectCompleteScannerReport(harness, "clear", 0, REPO_SHA);
  }, 60_000);

  it("suppresses the report email and fires Alertmanager alone when active CRITICAL findings exist", async () => {
    let remediationCalled = false;
    const { harness, failure } = await runWorkflow(
      {
        remediate: () => {
          remediationCalled = true;
          return Promise.resolve({ outcome: "no-changes", changedFiles: [] });
        },
      },
      [CRITICAL_VULNERABILITY],
    );
    expect(failure).toBeUndefined();
    expect(remediationCalled).toBe(false);
    expect(harness.reports).toEqual([]);
    expect(harness.alerts).toEqual([{ criticalCount: 1, repoSha: REPO_SHA }]);
  }, 60_000);

  it("resolves Alertmanager, skips remediation, and delivers report when all CRITICAL findings are accepted_risk in Hub Security", async () => {
    let remediationCalled = false;
    const { harness, failure } = await runWorkflow(
      {
        syncHubSecurity: async () => ({
          activeCriticalCount: 0,
          suppressedCriticalCount: 1,
          syncedCount: 1,
          suppressedFingerprints: ["trivy:fs:CVE-2026-1234:left-pad:bun.lock"],
          hubSynced: true,
        }),
        remediate: () => {
          remediationCalled = true;
          return Promise.resolve({ outcome: "no-changes", changedFiles: [] });
        },
      },
      [FIXABLE_CRITICAL_VULNERABILITY],
    );
    expect(failure).toBeUndefined();
    expect(remediationCalled).toBe(false);
    scannerTest.expectCompleteScannerReport(harness, "attention", 0, REPO_SHA);
  }, 60_000);

  it("opens a review remediation PR for fixable HIGH advisories and delivers report while Alertmanager stays resolved", async () => {
    const { harness, failure } = await runWorkflow(
      {
        remediate: () =>
          Promise.resolve({
            outcome: "pr-created",
            prUrl: "https://github.com/shepherdjerred/monorepo/pull/800",
            branchName: "chore/vuln-remediation-12345678",
            commitSha: "1234567890ab",
            autoMergeEnabled: false,
            changedFiles: ["bun.lock"],
            resolvedCount: 1,
            unresolvedCount: 0,
            summary: "Upgraded chalk to 5.0.1.",
          }),
      },
      [FIXABLE_HIGH_VULNERABILITY],
    );
    expect(failure).toBeUndefined();
    scannerTest.expectCompleteScannerReport(harness, "changed", 0, REPO_SHA);
    expect(harness.reports[0]?.remediation?.prUrl).toBe(
      "https://github.com/shepherdjerred/monorepo/pull/800",
    );
    expect(harness.reports[0]?.remediation?.autoMergeEnabled).toBe(false);
  }, 60_000);

  it("isolates remediation errors so critical Alertmanager alert still publishes", async () => {
    const { harness, failure } = await runWorkflow(
      {
        remediate: () => Promise.reject(new Error("Codex timeout")),
      },
      [FIXABLE_CRITICAL_VULNERABILITY],
    );
    expect(failure).toBeUndefined();
    expect(harness.reports).toEqual([]);
    expect(harness.alerts).toEqual([{ criticalCount: 1, repoSha: REPO_SHA }]);
  }, 60_000);

  it("reports a refused proposal with its reason and does not repeat the turn", async () => {
    let attempts = 0;
    const { harness } = await runWorkflow(
      {
        remediate: () => {
          attempts += 1;
          return Promise.reject(
            ApplicationFailure.nonRetryable(
              "Remediation stopped: not a version update",
              "MainVulnRemediationRefused",
            ),
          );
        },
      },
      [FIXABLE_HIGH_VULNERABILITY],
    );
    expect(attempts).toBe(1);
    expect(harness.reports[0]?.remediation).toMatchObject({
      outcome: "partial",
      summary: expect.stringContaining("not a version update"),
    });
  }, 60_000);

  it("delivers a failed report before rethrowing a scan failure", async () => {
    const { harness, failure } = await runWorkflow({
      scan: () => {
        throw new Error("trivy database unavailable");
      },
    });
    expect(failure).toBeInstanceOf(Error);
    scannerTest.expectFailedScannerReport(harness);
  }, 60_000);

  it("never contradicts a delivered scan report when the alert publish fails", async () => {
    const { harness, failure } = await runWorkflow(
      {
        publish: () => {
          throw new Error("alertmanager unreachable");
        },
      },
      [FIXABLE_HIGH_VULNERABILITY],
    );
    expect(failure).toBeInstanceOf(Error);
    scannerTest.expectNoContradictoryFailureReport(harness, "attention");
  }, 120_000);
});
