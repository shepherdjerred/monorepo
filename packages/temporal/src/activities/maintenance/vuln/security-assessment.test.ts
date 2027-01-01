import { describe, test, expect, vi } from "vitest";
import { assessmentGroups } from "./assessment-groups.ts";
import {
  findingDetails,
  assessGroup,
  shouldSubmit,
  reconcileMissing,
} from "./security-assessment.ts";
import type { Assessment } from "./assessment-model.ts";
import type {
  HubSecurityFindingSummary,
  HubSecurityClient,
} from "#lib/security/client.ts";
import type { MainVulnScanVulnerability } from "#shared/reports/main-vuln-scan-report.ts";

const row: MainVulnScanVulnerability = {
  target: "bun.lock",
  pkgName: "sample",
  installedVersion: "1",
  severity: "HIGH",
  vulnerabilityId: "CVE-2026-1000",
};
const material: Assessment = {
  outcome: "material",
  confidence: "high",
  advisory: row.vulnerabilityId,
  impact: "service disruption",
  recommendation: "Upgrade sample",
  rationale: "affected runtime",
  effort: "small",
};
const previous: HubSecurityFindingSummary = {
  id: "1",
  number: 1,
  identifier: "SEC-1",
  projectSlug: "monorepo",
  fingerprint: "triage:123",
  title: "sample",
  severity: "high",
  status: "open",
  category: "assessed-risk",
  commit: null,
};
function single(rows: MainVulnScanVulnerability[]) {
  const groups = assessmentGroups(rows, {});
  expect(groups).toHaveLength(1);
  const first = groups[0];
  if (first === undefined) throw new Error("Missing group");
  return first;
}
function assessmentBatch() {
  const batch: Parameters<typeof assessGroup>[0] = {
    client: {
      updateFinding: vi.fn(),
      upsertFinding: vi.fn(async () => previous),
      logScan: vi.fn(),
      listFindings: vi.fn(),
      upsertProject: vi.fn(),
    },
    result: {
      observedAt: "2027-01-01T00:00:00Z",
      command: "trivy",
      repoSha: "aaaa",
      exitCode: 0,
      vulnerabilities: [row],
      excerpt: "",
    },
    stats: {
      assessed: 0,
      cached: 0,
      deferred: 0,
      promoted: 0,
      uncertain: 0,
      budgetExhausted: false,
      errors: 0,
      estimatedCostUsd: 0,
      unpricedRequests: 0,
    },
    cache: { get: vi.fn(async () => material), put: vi.fn() },
    infer: vi.fn(async () => material),
    signal: new AbortController().signal,
    heartbeat: vi.fn(),
    deadline: Date.now() + 60_000,
    hasKey: true,
  };
  return batch;
}
describe("read-only security assessment", () => {
  test("one image upgrade combines multiple affected packages without collapsing distinct images", () => {
    const image = {
      ...row,
      source: "image" as const,
      imageRepo: "example.com/app",
    };
    const second = { ...image, pkgName: "libexample" };
    const group = single([image, second]);
    expect(group.evidence.packages).toEqual(["libexample", "sample"]);
    expect(group.key).toBe(single([second, image]).key);
    expect(
      assessmentGroups(
        [image, { ...second, imageRepo: "example.com/other" }],
        {},
      ),
    ).toHaveLength(2);
  });
  test("unchanged cached assessments neither call a model nor write the finding", async () => {
    const group = single([row]);
    const batch = assessmentBatch();
    await assessGroup(batch, group, { ...previous, evidenceKey: group.key });
    expect(batch.infer).not.toHaveBeenCalled();
    expect(batch.client.upsertFinding).not.toHaveBeenCalled();
    expect(batch.stats.cached).toBe(1);
  });
  test("failed reassessment keeps the request pending and preserves the last successful assessment", async () => {
    const batch = assessmentBatch();
    vi.mocked(batch.infer).mockRejectedValueOnce(
      new Error("provider unavailable"),
    );
    await assessGroup(batch, single([row]), {
      ...previous,
      reassessmentRequested: true,
    });
    expect(batch.client.upsertFinding).not.toHaveBeenCalled();
    expect(batch.cache.put).not.toHaveBeenCalled();
    expect(batch.stats).toMatchObject({ deferred: 1, errors: 1 });
  });
  test("Hub refusal propagates and never checkpoints a failed reassessment", async () => {
    const batch = assessmentBatch();
    vi.mocked(batch.client.upsertFinding).mockRejectedValueOnce(
      new Error("403"),
    );
    await expect(
      assessGroup(batch, single([row]), {
        ...previous,
        reassessmentRequested: true,
      }),
    ).rejects.toThrow("403");
    expect(batch.cache.put).not.toHaveBeenCalled();
  });
  test("a budget deferral makes no model call and cannot clear a request", async () => {
    const batch = assessmentBatch();
    batch.stats.budgetExhausted = true;
    await assessGroup(batch, single([row]), {
      ...previous,
      reassessmentRequested: true,
    });
    expect(batch.infer).not.toHaveBeenCalled();
    expect(batch.client.upsertFinding).not.toHaveBeenCalled();
    expect(batch.stats.deferred).toBe(1);
  });
  test("merges advisories behind the same fix with stable identity and evidence", () => {
    const other = { ...row, vulnerabilityId: "CVE-2026-1001" };
    const first = single([row, other]);
    expect(first.key).toBe(single([other, row]).key);
    expect(first.fp).toBe(single([row]).fp);
    expect(first.key).not.toBe(single([row]).key);
    expect(first.key).not.toBe(
      single([{ ...row, workloads: ["server"] }, other]).key,
    );
    expect(findingDetails(first, material).description).toContain(
      "CVE-2026-1001",
    );
  });
  test("orders known exploitation first and separates distinct upgrade targets", () => {
    const groups = assessmentGroups(
      [
        row,
        {
          ...row,
          target: "other.lock",
          vulnerabilityId: "CVE-2026-1001",
          severity: "CRITICAL",
        },
      ],
      { kev: new Set([row.vulnerabilityId]) },
    );
    expect(groups).toHaveLength(2);
    expect(groups[0]?.evidence.kev).toEqual([row.vulnerabilityId]);
  });
  test("only promotes high-confidence actionable assessments citing submitted evidence", () => {
    const group = single([row]);
    expect(shouldSubmit(group, material, undefined)).toBe(true);
    expect(
      shouldSubmit(group, { ...material, outcome: "routine" }, undefined),
    ).toBe(false);
    expect(
      shouldSubmit(group, { ...material, confidence: "low" }, undefined),
    ).toBe(false);
    expect(
      shouldSubmit(group, { ...material, advisory: "unrelated" }, undefined),
    ).toBe(false);
  });
  test("does not rewrite a decision on identical evidence unless reassessment was requested", () => {
    const group = single([row]);
    const existing = { ...previous, evidenceKey: group.key };
    expect(shouldSubmit(group, material, existing)).toBe(false);
    expect(
      shouldSubmit(group, material, {
        ...existing,
        reassessmentRequested: true,
      }),
    ).toBe(true);
    expect(
      shouldSubmit(
        group,
        { ...material, outcome: "uncertain" },
        { ...existing, evidenceKey: "old" },
      ),
    ).toBe(true);
  });
  test("only a complete successful scan can verify that a previous group vanished", async () => {
    const updateFinding = vi.fn(async () => previous);
    const client: HubSecurityClient = {
      updateFinding,
      listFindings: vi.fn(),
      upsertFinding: vi.fn(),
      upsertProject: vi.fn(),
      logScan: vi.fn(),
    };
    const input = {
      clusterInventoryUnavailable: false,
      suppressedFingerprints: [],
      result: {
        observedAt: "2026-01-01T00:00:00Z",
        repoSha: "aaaa",
        command: "trivy",
        exitCode: 0,
        vulnerabilities: [],
        excerpt: "",
        scannedImageCount: 4,
      },
    };
    const existing = new Map([["triage:123", previous]]);
    await reconcileMissing(
      client,
      { ...input, clusterInventoryUnavailable: true },
      existing,
      new Set(),
    );
    await reconcileMissing(
      client,
      { ...input, result: { ...input.result, warnings: ["skipped"] } },
      existing,
      new Set(),
    );
    await reconcileMissing(client, input, existing, new Set(existing.keys()));
    expect(updateFinding).not.toHaveBeenCalled();
    await reconcileMissing(client, input, existing, new Set());
    expect(updateFinding).toHaveBeenCalledWith(
      expect.objectContaining({ ref: "1", status: "fixed" }),
    );
  });
});
