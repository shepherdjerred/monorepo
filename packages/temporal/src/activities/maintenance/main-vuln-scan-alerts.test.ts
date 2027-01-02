import {
  buildHubReportIngestItem,
  HUB_REPORT_INGEST_BATCH_BYTES,
} from "#activities/reports/report-hub-ingest.ts";
import { buildMainVulnScanReport } from "#shared/reports/main-vuln-scan-report.ts";
import { inventoryRows } from "./vuln/archive.ts";
import { describe, expect, test, vi } from "vitest";
import {
  HubSecurityTrpcError,
  type HubSecurityClient,
  type HubSecurityFindingSummary,
} from "#lib/security/client.ts";
import {
  needsSecurityReview,
  syncMainVulnFindingsToHubSecurity,
} from "./main-vuln-scan-alerts.ts";
import {
  createInMemoryVulnSpillStore,
  spillClusterImageVulnerabilities,
} from "./vuln/spill.ts";
import type { MainVulnScanResult } from "#shared/reports/main-vuln-scan-report.ts";

const REPO_SHA = "d9ea9584e0123456789abcdef0123456789abcde";

test("review notifications respect current operator choices and evidence", () => {
  const now = new Date("2027-01-01T00:00:00Z");
  const item = { category: "assessed-decision", severity: "high" as const };
  const later = {
    ...item,
    decisions: [
      {
        action: "defer" as const,
        actor: "human:test",
        rationale: "Waiting for upstream",
        until: "2027-01-02T00:00:00Z",
        at: now.toISOString(),
      },
    ],
  };
  expect(needsSecurityReview(item, now)).toBe(true);
  expect(needsSecurityReview({ ...item, category: "assessed-risk" }, now)).toBe(
    false,
  );
  expect(needsSecurityReview(later, now)).toBe(false);
  expect(needsSecurityReview({ ...later, decisionStale: true }, now)).toBe(
    true,
  );
  expect(needsSecurityReview(later, new Date("2027-01-02T00:00:00Z"))).toBe(
    true,
  );
});

function makeScanResult(
  vulnerabilities: MainVulnScanResult["vulnerabilities"],
  extra: Partial<MainVulnScanResult> = {},
): MainVulnScanResult {
  return {
    observedAt: "2026-12-26T12:00:00.000Z",
    repoSha: REPO_SHA,
    command: "trivy fs --format json .",
    exitCode: 0,
    vulnerabilities,
    excerpt: "test excerpt",
    ...extra,
  };
}

describe("syncMainVulnFindingsToHubSecurity", () => {
  test("archives over ten thousand observations in one searchable report without rendering a giant email", () => {
    const observations = Array.from({ length: 10_500 }, (_, index) => ({
      vulnerabilityId: "CVE-2026-" + String(10_000 + (index % 3500)),
      pkgName: "libexample",
      installedVersion: "2.0.2",
      fixedVersion: "2.0.4",
      severity: "HIGH" as const,
      target: "debian 12",
      source: "image" as const,
      imageRepo: "registry.example.com/service-" + String(index % 150),
      imageDigest: "sha256:" + String(index).padStart(64, "0"),
    }));
    const result = makeScanResult(observations);
    const report = buildMainVulnScanReport(result.observedAt, result);
    const item = buildHubReportIngestItem({
      addresses: {
        sender: "Temporal Reports <reports@sjer.red>",
        recipient: "test@example.com",
      },
      delivery: { deliveryStatus: "skipped", skipReason: "archived" },
      report: {
        ...report,
        findings: inventoryRows(observations, new Set()),
        schemaVersion: 1,
        reportRunId: "test-scan",
        completedAt: result.observedAt,
        provenance: { workflowId: "test", runId: "run" },
      },
    });
    expect(item.report.findings).toHaveLength(3500);
    expect(item.report.findings.at(-1)?.detail).toContain(
      observations.at(-1)?.imageDigest,
    );
    expect(Buffer.byteLength(JSON.stringify({ items: [item] }))).toBeLessThan(
      HUB_REPORT_INGEST_BATCH_BYTES,
    );
  });
  test("falls back gracefully when OPS_DASHBOARD_URL is unconfigured", async () => {
    const result = await syncMainVulnFindingsToHubSecurity(
      {
        result: makeScanResult([
          {
            vulnerabilityId: "CVE-2026-1",
            pkgName: "left-pad",
            installedVersion: "1.0.0",
            severity: "CRITICAL",
            target: "bun.lock",
            source: "fs",
          },
        ]),
      },
      { env: {} },
    );

    expect(result).toEqual({
      activeCriticalCount: 1,
      suppressedCriticalCount: 0,
      syncedCount: 0,
      suppressedFingerprints: [],
      hubSynced: false,
    });
  });

  test("logs coverage and honors archived suppressions without any finding writes", async () => {
    const client: HubSecurityClient = {
      upsertProject: vi.fn(),
      logScan: vi.fn(async () => ({
        id: "scan-uuid-1",
        projectSlug: "monorepo",
        kind: "trivy-daily",
        title: "Daily Trivy vulnerability scan",
        commit: REPO_SHA,
        scope: "main fs + 1 cluster images",
        summary: "test excerpt",
      })),
      upsertFinding: vi.fn(),
      updateFinding: vi.fn(),
      listFindings: vi.fn(
        async (input): Promise<HubSecurityFindingSummary[]> => {
          expect(input.includeArchived).toBe(true);
          const row: HubSecurityFindingSummary = {
            id: "archive",
            number: 1,
            identifier: "SEC-1",
            projectSlug: "monorepo",
            fingerprint: "manual:example",
            title: "fixture",
            severity: "critical",
            category: "dependency-vulnerability",
            status: "accepted_risk",
            commit: REPO_SHA,
          };
          return input.offset === 0
            ? Array.from({ length: 500 }, () => row)
            : [
                {
                  ...row,
                  fingerprint: "trivy:fs:CVE-2026-2:accepted-pkg:bun.lock",
                },
              ];
        },
      ),
    };

    const summary = await syncMainVulnFindingsToHubSecurity(
      {
        result: makeScanResult(
          [
            {
              vulnerabilityId: "CVE-2026-1",
              pkgName: "left-pad",
              installedVersion: "1.3.0",
              fixedVersion: "1.3.1",
              severity: "CRITICAL",
              target: "bun.lock",
              source: "fs",
            },
            {
              vulnerabilityId: "CVE-2026-2",
              pkgName: "accepted-pkg",
              installedVersion: "2.0.0",
              severity: "CRITICAL",
              target: "bun.lock",
              source: "fs",
            },
            {
              vulnerabilityId: "CVE-2026-3",
              pkgName: "openssl",
              installedVersion: "3.0.0",
              severity: "HIGH",
              target: "debian 12",
              source: "image",
              imageRepo: "docker.io/shepherdjerred/temporal-worker",
              imageDigest: `sha256:${"a".repeat(64)}`,
            },
          ],
          {
            scannedImageCount: 1,
            warnings: [
              "Image scan skipped for ghcr.io/siderolabs/flaky-image@sha256:bbbbbbbbbbbb: 429 rate limit",
            ],
          },
        ),
      },
      { client },
    );

    expect(summary).toEqual({
      activeCriticalCount: 1,
      suppressedCriticalCount: 1,
      syncedCount: 3,
      suppressedFingerprints: ["trivy:fs:CVE-2026-2:accepted-pkg:bun.lock"],
      hubSynced: true,
    });

    expect(client.upsertFinding).not.toHaveBeenCalled();
    expect(client.updateFinding).not.toHaveBeenCalled();
    expect(client.listFindings).toHaveBeenCalledTimes(2);
  });
});

describe("syncMainVulnFindingsToHubSecurity project bootstrap", () => {
  test("bootstraps the monorepo project if Hub Security returns NOT_FOUND on logScan", async () => {
    let attempts = 0;
    const upsertProject = vi.fn(async () => ({
      id: "proj-1",
      slug: "monorepo",
      name: "Monorepo",
    }));
    const client: HubSecurityClient = {
      upsertProject,
      logScan: vi.fn(async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new HubSecurityTrpcError(
            'Project "monorepo" not found',
            404,
            "NOT_FOUND",
          );
        }
        return {
          id: "scan-2",
          projectSlug: "monorepo",
          kind: "trivy-daily",
          title: "Daily Trivy vulnerability scan",
          commit: REPO_SHA,
          scope: "main fs",
          summary: "0 HIGH/CRITICAL",
        };
      }),
      upsertFinding: vi.fn(),
      listFindings: vi.fn(async () => []),
      updateFinding: vi.fn(),
    };

    const summary = await syncMainVulnFindingsToHubSecurity(
      { result: makeScanResult([]) },
      { client },
    );
    expect(upsertProject).toHaveBeenCalledTimes(1);
    expect(summary.hubSynced).toBe(true);
    expect(summary.activeCriticalCount).toBe(0);
  });

  test("hydrates spilled cluster-image vulnerabilities from SeaweedFS S3 when imageVulnerabilitiesRef is present", async () => {
    const { store: spillStore } = createInMemoryVulnSpillStore();

    const spilledImageVulns = [
      {
        vulnerabilityId: "CVE-2026-8001",
        pkgName: "openssl",
        installedVersion: "3.0.0",
        fixedVersion: "3.0.1",
        severity: "CRITICAL" as const,
        target: "debian 12",
        source: "image" as const,
        imageRepo: "docker.io/shepherdjerred/temporal-worker",
      },
      {
        vulnerabilityId: "CVE-2026-8002",
        pkgName: "curl",
        installedVersion: "8.0.0",
        severity: "HIGH" as const,
        target: "debian 12",
        source: "image" as const,
        imageRepo: "ghcr.io/siderolabs/talos",
      },
    ];
    const spilled = await spillClusterImageVulnerabilities({
      observedAt: "2026-12-26T12:00:00.000Z",
      repoSha: REPO_SHA,
      vulnerabilities: spilledImageVulns,
      store: spillStore,
    });

    const client: HubSecurityClient = {
      upsertProject: vi.fn(),
      logScan: vi.fn(async (input) => ({
        id: "scan-spill-1",
        projectSlug: input.projectSlug,
        kind: input.kind,
        title: input.title,
        commit: input.commit ?? null,
        scope: input.scope ?? null,
        summary: input.summary ?? null,
      })),
      upsertFinding: vi.fn(),
      listFindings: vi.fn(async () => []),
      updateFinding: vi.fn(),
    };

    const summary = await syncMainVulnFindingsToHubSecurity(
      {
        result: makeScanResult(
          [
            {
              vulnerabilityId: "CVE-2026-0001",
              pkgName: "left-pad",
              installedVersion: "1.0.0",
              severity: "HIGH",
              target: "bun.lock",
              source: "fs",
            },
            // Only the fixable subset is inline, while the unfixable curl CVE is only in S3.
            ...spilled.inlineSubset,
          ],
          {
            scannedImageCount: 2,
            imageVulnerabilitiesRef: spilled.ref,
          },
        ),
      },
      { client, spillStore },
    );

    expect(summary).toEqual({
      activeCriticalCount: 1,
      suppressedCriticalCount: 0,
      syncedCount: 3,
      suppressedFingerprints: [],
      hubSynced: true,
    });
    expect(client.upsertFinding).not.toHaveBeenCalled();
    const rows = inventoryRows(spilledImageVulns, new Set());
    expect(rows.map((row) => row.summary)).toContain(
      "CVE-2026-8002 · curl@8.0.0",
    );
    expect(rows[1]?.detail).toContain("ghcr.io/siderolabs/talos");
  });
});
