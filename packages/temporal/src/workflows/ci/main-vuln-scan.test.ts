import { Worker } from "@temporalio/worker";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";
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
    scannedImageCount: 1,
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
  options: { workflowId?: string; legacy?: boolean } = {},
): Promise<{
  harness: scannerTest.ScannerWorkflowHarness;
  failure: unknown;
  reviews: number;
  archives: SyncMainVulnFindingsInput[];
  assessments: SyncMainVulnFindingsInput[];
}> {
  const harness = scannerTest.createScannerWorkflowHarness();
  const archives: SyncMainVulnFindingsInput[] = [];
  let reviews = 0;
  const assessments: SyncMainVulnFindingsInput[] = [];
  const workflowId =
    options.workflowId ?? `test-main-vuln-scan-${crypto.randomUUID()}`;
  const failure = await scannerTest.runScannerWorkflow(getTestEnv(), {
    workflow: runMainVulnScanWorkflow,
    workflowId,
    ...(options.legacy === true
      ? {
          patchActivationCallback: ({ patchId }: { patchId: string }) =>
            patchId !== "main-vuln-triage-only-v1",
        }
      : {}),
    taskQueue: TASK_QUEUES.MAINTENANCE,
    workers: [
      {
        taskQueue: TASK_QUEUES.INFRA,
        activities: {
          assessMainVulnScan: (input: SyncMainVulnFindingsInput) => {
            assessments.push(input);
          },
          listRunningClusterImages:
            overrides.listClusterImages ??
            (async () => [
              {
                imageRef: "registry.example.com/service@sha256:abc",
                repository: "registry.example.com/service",
                digest: "sha256:abc",
                isFirstParty: false,
              },
            ]),
        },
      },
      {
        taskQueue: TASK_QUEUES.REPORTS,
        activities: {
          archiveMainVulnScan: (input: SyncMainVulnFindingsInput) => {
            archives.push(input);
          },
          publishSecurityReviewAlert: async () => {
            reviews++;
          },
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
  return { harness, failure, archives, assessments, reviews };
}

describe("runMainVulnScanWorkflow", () => {
  it.each([true, false])(
    "replays scanner histories (legacy %s)",
    async (legacy) => {
      const workflowId = "scanner-replay-" + crypto.randomUUID();
      let calls = 0;
      const { failure, archives, reviews } = await runWorkflow(
        {
          remediate: async () => {
            calls++;
            return { outcome: "no-changes", changedFiles: [] };
          },
        },
        [FIXABLE_HIGH_VULNERABILITY],
        { workflowId, legacy },
      );
      expect(failure).toBeUndefined();
      expect(calls).toBe(legacy ? 1 : 0);
      expect(archives).toHaveLength(legacy ? 0 : 1);
      expect(reviews).toBe(legacy ? 0 : 1);
      const history = await getTestEnv()
        .client.workflow.getHandle(workflowId)
        .fetchHistory();
      await Worker.runReplayHistory(
        {
          workflowBundle: await workflowBundleFor(
            new URL("../index.ts", import.meta.url).pathname,
          ),
        },
        history,
      );
    },
    120_000,
  );
  it("archives one clear report without email and resolves the alert on a clean scan", async () => {
    const { harness, failure, archives, assessments } = await runWorkflow({});
    expect(failure).toBeUndefined();
    expect(harness.reports).toEqual([]);
    expect(harness.alerts).toEqual([{ criticalCount: 0, repoSha: REPO_SHA }]);
    expect(archives).toHaveLength(1);
    expect(assessments).toHaveLength(1);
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

  it("resolves Alertmanager, skips remediation and email when all CRITICAL findings are accepted_risk in Hub Security", async () => {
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
    expect(harness.reports).toEqual([]);
    expect(harness.alerts).toEqual([{ criticalCount: 0, repoSha: REPO_SHA }]);
  }, 60_000);

  it.each([FIXABLE_HIGH_VULNERABILITY, FIXABLE_CRITICAL_VULNERABILITY])(
    "archives and assesses $severity without starting remediation",
    async (v) => {
      let attempts = 0;
      const { harness, failure, archives, assessments } = await runWorkflow(
        {
          remediate: () => {
            attempts++;
            return Promise.reject(new Error("unexpected remediation"));
          },
        },
        [v],
      );
      expect(failure).toBeUndefined();
      expect(attempts).toBe(0);
      expect(archives[0]?.result.vulnerabilities).toEqual([v]);
      expect(assessments[0]?.result.vulnerabilities).toEqual([v]);
      expect(harness.alerts).toEqual([
        { criticalCount: v.severity === "HIGH" ? 0 : 1, repoSha: REPO_SHA },
      ]);
      expect(harness.reports).toEqual([]);
    },
    60_000,
  );

  it("keeps empty inventory unverified through archival and assessment", async () => {
    const { failure, archives, assessments } = await runWorkflow({
      listClusterImages: async () => [],
      scan: async () => ({ ...scanResult([]), scannedImageCount: 0 }),
    });
    expect(failure).toBeUndefined();
    expect(archives[0]?.clusterInventoryUnavailable).toBe(true);
    expect(assessments[0]?.clusterInventoryUnavailable).toBe(true);
  }, 60_000);
  it("refuses filesystem output with a nonzero exit", async () => {
    const { failure, harness, archives, assessments } = await runWorkflow({
      scan: async () => ({ ...scanResult([]), exitCode: 1 }),
    });
    expect(failure).toBeInstanceOf(Error);
    expect(archives).toHaveLength(0);
    expect(assessments).toHaveLength(0);
    scannerTest.expectFailedScannerReport(harness);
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

  it("never sends a contradictory email when the alert publish fails", async () => {
    const { harness, failure } = await runWorkflow(
      {
        publish: () => {
          throw new Error("alertmanager unreachable");
        },
      },
      [FIXABLE_HIGH_VULNERABILITY],
    );
    expect(failure).toBeInstanceOf(Error);
    expect(harness.reports).toEqual([]);
  }, 120_000);
});
