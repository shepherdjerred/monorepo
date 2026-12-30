import { describe, expect, test, vi } from "vitest";
import {
  HubSecurityTrpcError,
  type HubSecurityClient,
  type HubSecurityFindingSummary,
} from "#lib/security/client.ts";
import { syncMainVulnFindingsToHubSecurity } from "./main-vuln-scan-alerts.ts";
import {
  createInMemoryVulnSpillStore,
  spillClusterImageVulnerabilities,
} from "./vuln/spill.ts";
import type { MainVulnScanResult } from "#shared/reports/main-vuln-scan-report.ts";

const REPO_SHA = "d9ea9584e0123456789abcdef0123456789abcde";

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

  test("logs scan, upserts findings without status, preserves suppressed statuses, and marks vanished trivy findings fixed", async () => {
    const upsertedInputs: unknown[] = [];
    const updatedInputs: unknown[] = [];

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
      upsertFinding: vi.fn(async (input) => {
        upsertedInputs.push(input);
        const status =
          input.fingerprint === "trivy:fs:CVE-2026-2:accepted-pkg:bun.lock"
            ? "accepted_risk"
            : "open";
        return {
          id: `finding-${String(upsertedInputs.length)}`,
          number: upsertedInputs.length,
          identifier: `SEC-${String(upsertedInputs.length)}`,
          projectSlug: "monorepo",
          fingerprint: input.fingerprint ?? null,
          title: input.title,
          severity: input.severity,
          category: input.category,
          status,
          commit: REPO_SHA,
        } satisfies HubSecurityFindingSummary;
      }),
      listFindings: vi.fn(async (): Promise<HubSecurityFindingSummary[]> => [
        // Still active -> should NOT be marked fixed
        {
          id: "existing-active",
          number: 1,
          identifier: "SEC-1",
          projectSlug: "monorepo",
          fingerprint: "trivy:fs:CVE-2026-1:left-pad:bun.lock",
          title: "active",
          severity: "critical",
          category: "dependency-vulnerability",
          status: "open",
          commit: REPO_SHA,
        },
        // Vanished trivy finding -> SHOULD be marked fixed
        {
          id: "existing-vanished",
          number: 2,
          identifier: "SEC-2",
          projectSlug: "monorepo",
          fingerprint: "trivy:fs:CVE-2025-9999:old-pkg:bun.lock",
          title: "vanished",
          severity: "high",
          category: "dependency-vulnerability",
          status: "open",
          commit: "oldsha",
        },
        // Non-trivy manual finding -> should NOT be touched
        {
          id: "existing-manual",
          number: 3,
          identifier: "SEC-3",
          projectSlug: "monorepo",
          fingerprint: "manual:auth-bypass",
          title: "manual",
          severity: "high",
          category: "access-control",
          status: "open",
          commit: "oldsha",
        },
        // Image finding whose repo had a scan warning -> should NOT be marked fixed
        {
          id: "existing-warned-img",
          number: 4,
          identifier: "SEC-4",
          projectSlug: "monorepo",
          fingerprint:
            "trivy:img:CVE-2026-8:openssl:ghcr.io/siderolabs/flaky-image",
          title: "warned image",
          severity: "critical",
          category: "container-vulnerability",
          status: "open",
          commit: "oldsha",
        },
      ]),
      updateFinding: vi.fn(
        async (input): Promise<HubSecurityFindingSummary> => {
          updatedInputs.push(input);
          return {
            id: input.ref,
            number: 2,
            identifier: "SEC-2",
            projectSlug: "monorepo",
            fingerprint: "trivy:fs:CVE-2025-9999:old-pkg:bun.lock",
            title: "vanished",
            severity: "high",
            category: "dependency-vulnerability",
            status: "fixed",
            commit: REPO_SHA,
          };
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
      // 1 active CRITICAL from this run + 1 retained warned CRITICAL image finding.
      activeCriticalCount: 2,
      suppressedCriticalCount: 1,
      syncedCount: 3,
      suppressedFingerprints: ["trivy:fs:CVE-2026-2:accepted-pkg:bun.lock"],
      hubSynced: true,
    });

    // Verify status is omitted on every upsert so accepted_risk/false_positive are preserved.
    for (const call of upsertedInputs) {
      expect(call).not.toHaveProperty("status");
    }
    expect(upsertedInputs[2]).toMatchObject({
      fingerprint:
        "trivy:img:CVE-2026-3:openssl:docker.io/shepherdjerred/temporal-worker",
      category: "container-vulnerability",
    });

    // Only the vanished trivy finding (not manual, not active, not warned image) is marked fixed.
    expect(updatedInputs).toEqual([
      expect.objectContaining({
        ref: "existing-vanished",
        status: "fixed",
        commit: REPO_SHA,
      }),
    ]);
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

    const upsertedFingerprints: string[] = [];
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
      upsertFinding: vi.fn(async (input) => {
        if (input.fingerprint !== undefined) {
          upsertedFingerprints.push(input.fingerprint);
        }
        return {
          id: `f-${String(upsertedFingerprints.length)}`,
          number: upsertedFingerprints.length,
          identifier: `SEC-${String(upsertedFingerprints.length)}`,
          projectSlug: "monorepo",
          fingerprint: input.fingerprint ?? null,
          title: input.title,
          severity: input.severity,
          category: input.category,
          status: "open" as const,
          commit: REPO_SHA,
        };
      }),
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
    expect(upsertedFingerprints).toEqual([
      "trivy:fs:CVE-2026-0001:left-pad:bun.lock",
      "trivy:img:CVE-2026-8001:openssl:docker.io/shepherdjerred/temporal-worker",
      "trivy:img:CVE-2026-8002:curl:ghcr.io/siderolabs/talos",
    ]);
  });
});
