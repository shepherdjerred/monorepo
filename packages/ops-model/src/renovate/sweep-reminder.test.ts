import { describe, expect, test } from "vitest";
import { ReportEnvelopeV1Schema } from "@shepherdjerred/ops-model/reports/report-envelope.ts";
import type { RenovateActivityReportInput } from "./critical-cve-alert.ts";
import type {
  RankedRenovateUpdate,
  RenovateRankingSnapshot,
} from "./ranking.ts";
import { buildRenovateSweepReminderReport } from "./sweep-reminder.ts";

function parseEnvelope(report: RenovateActivityReportInput) {
  return ReportEnvelopeV1Schema.parse({
    ...report,
    schemaVersion: 1,
    reportRunId: "test-run-1",
    completedAt: NOW_ISO,
    provenance: {
      ...report.provenance,
      workflowId: "wf-test",
      runId: "run-test",
    },
  });
}

const BASE_SHA = "b".repeat(40);
const NOW_ISO = "2026-12-28T17:00:00.000Z";

function makeCandidate(
  overrides: Partial<RankedRenovateUpdate> & {
    packageName?: string;
    filePath?: string;
    currentVersion?: string;
    targetVersion?: string;
  } = {},
): RankedRenovateUpdate {
  const packageName = overrides.packageName ?? "postcss";
  const filePath = overrides.filePath ?? "package.json";
  const currentVersion = overrides.currentVersion ?? "8.5.33";
  const targetVersion = overrides.targetVersion ?? "8.5.34";
  return {
    id: overrides.id ?? `cand-${packageName}`,
    name: overrides.name ?? packageName,
    ecosystem: overrides.ecosystem ?? "npm",
    targets: overrides.targets ?? [
      {
        manager: "npm",
        datasource: "npm",
        packageName,
        filePath,
        currentValue: currentVersion,
        targetValue: targetVersion,
        currentVersion,
        targetVersion,
        currentDigest: null,
        digest: null,
      },
    ],
    urgency: overrides.urgency ?? "medium",
    effort: overrides.effort ?? "xs",
    needed: overrides.needed ?? true,
    rationale: overrides.rationale ?? "Routine update",
    evidenceUrls: overrides.evidenceUrls ?? [],
    bake: overrides.bake ?? {
      state: "ready",
      eligibleAt: NOW_ISO,
      latestReleaseAt: NOW_ISO,
      reason: "Aged >=30d",
    },
    blockers: overrides.blockers ?? [],
    securityAdvisory: overrides.securityAdvisory,
  };
}

function makeSnapshot(
  candidates: RankedRenovateUpdate[],
  overrides: Partial<RenovateRankingSnapshot> = {},
): RenovateRankingSnapshot {
  return {
    scannedAt: NOW_ISO,
    baseSha: BASE_SHA,
    coverage: "complete",
    warnings: [],
    candidates,
    ...overrides,
  };
}

describe("buildRenovateSweepReminderReport", () => {
  test("sends an all-clear email when 0 actionable updates are pending", () => {
    const waitingCandidate = makeCandidate({
      packageName: "fresh-pkg",
      bake: {
        state: "waiting",
        eligibleAt: "2027-01-20T00:00:00.000Z",
        latestReleaseAt: NOW_ISO,
        reason: "Under 30d",
      },
    });
    const heldHono = makeCandidate({
      packageName: "hono",
      securityAdvisory: {
        ids: ["GHSA-p6xx-57qc-3wxr"],
        maxSeverity: "HIGH",
        source: "osv",
      },
    });
    const report = buildRenovateSweepReminderReport({
      snapshot: makeSnapshot([waitingCandidate, heldHono]),
      startedAt: NOW_ISO,
    });
    expect(report.verdict).toBe("clear");
    expect(report.title).toContain("All Clear");
    expect(parseEnvelope(report).verdict).toBe("clear");
    expect(
      report.findings.some(
        (finding) => finding.section === "Intentional holds to re-evaluate",
      ),
    ).toBe(true);
  });

  test("returns inconclusive when 0 actionable updates are found under partial scan coverage", () => {
    const report = buildRenovateSweepReminderReport({
      snapshot: makeSnapshot([], {
        coverage: "partial",
        warnings: ["OSV advisory lookup timed out for 2 targets."],
      }),
      startedAt: NOW_ISO,
    });
    expect(report.execution).toBe("partial");
    expect(report.verdict).toBe("inconclusive");
    expect(report.checks[0]?.status).toBe("failed");
    expect(parseEnvelope(report).verdict).toBe("inconclusive");
  });

  test("groups security, cluster, and eligible >=30d updates with herdr dispatch prompt", () => {
    const sec = makeCandidate({
      packageName: "ghcr.io/home-assistant/home-assistant",
      filePath: "fixture/catalog.json",
      currentVersion: "2026.12.1",
      targetVersion: "2026.12.3",
      securityAdvisory: {
        ids: ["RELEASE-SECURITY:2026.12.2"],
        maxSeverity: "HIGH",
        source: "release-notes",
      },
    });
    const routine = makeCandidate({
      packageName: "postcss",
      currentVersion: "8.5.33",
      targetVersion: "8.5.34",
    });
    const talos = makeCandidate({
      packageName: "siderolabs/talos",
      filePath: "fixture/catalog.json",
      currentVersion: "1.14.8",
      targetVersion: "1.15.0",
    });

    const report = buildRenovateSweepReminderReport({
      snapshot: makeSnapshot([sec, routine, talos]),
      startedAt: NOW_ISO,
    });
    expect(report.verdict).toBe("attention");
    expect(parseEnvelope(report).verdict).toBe("attention");
    expect(report.title).toContain("1 security, 1 routine (>=30d), 1 cluster");
    expect(
      report.actions.some((action) => action.includes("dependency-sweep")),
    ).toBe(true);
  });

  test("returns inconclusive report when ranking snapshot is missing", () => {
    const report = buildRenovateSweepReminderReport({
      snapshot: undefined,
      startedAt: NOW_ISO,
    });
    expect(report.verdict).toBe("inconclusive");
    expect(report.execution).toBe("partial");
    expect(parseEnvelope(report).verdict).toBe("inconclusive");
  });
});
