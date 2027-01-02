// Pure report assembly for the weekly main vulnerability scan — no I/O, no
// Bugsink/observability imports, so the workflow bundle can import it directly
// (same pattern as homelab-audit-report.ts).
import type { ReportRemediationV1 } from "@shepherdjerred/ops-model/reports/report-envelope.ts";
import type { ActivityReportInput } from "#shared/reports/report.ts";
import { buildScannerRemediationArtifacts } from "#shared/reports/scanner-remediation-report.ts";

export type ClusterImageRef = {
  workloads?: string[];
  /** Canonical digest-pinned image reference: `registry/repo@sha256:<64-hex>`. */
  imageRef: string;
  /** Normalized repository without digest (e.g. `docker.io/shepherdjerred/temporal-worker`). */
  repository: string;
  /** Exact `sha256:<64-hex>` digest. */
  digest: string;
  /** True for first-party images (`docker.io/shepherdjerred/*`). */
  isFirstParty: boolean;
};

export type MainVulnScanVulnerability = {
  workloads?: string[];
  vulnerabilityId: string;
  pkgName: string;
  installedVersion: string;
  fixedVersion?: string;
  severity: "HIGH" | "CRITICAL";
  target: string;
  title?: string;
  primaryUrl?: string;
  source?: "fs" | "image";
  imageDigest?: string;
  imageRepo?: string;
};

export type MainVulnScanSpillRef = {
  /** SeaweedFS S3 bucket holding the spilled cluster-image vulnerability list. */
  bucket: string;
  /** Object key for the spilled JSON payload. */
  key: string;
  /** Raw cluster-image vulnerability row count in the spilled payload. */
  totalCount: number;
  /** Raw CRITICAL cluster-image rows in the spilled payload. */
  criticalCount: number;
  /** Raw HIGH cluster-image rows in the spilled payload. */
  highCount: number;
  /** Deduplicated advisory/package/version group count across spilled image rows. */
  groupedCount: number;
  /** Deduplicated CRITICAL image advisory group count. */
  criticalGroupCount: number;
  /** Deduplicated HIGH image advisory group count. */
  highGroupCount: number;
};

export type MainVulnScanResult = {
  observedAt: string;
  repoSha: string;
  command: string;
  exitCode: number;
  /**
   * Inline vulnerabilities returned through Temporal history. When
   * `imageVulnerabilitiesRef` is set, this contains all FS vulnerabilities plus
   * a bounded fixable cluster-image subset to stay well below Temporal's
   * 512 KB payload warning threshold.
   */
  vulnerabilities: MainVulnScanVulnerability[];
  /** Bounded evidence excerpt (vulnerability ids per target). */
  excerpt: string;
  /** Number of unique running cluster images scanned (0 when not provided). */
  scannedImageCount?: number;
  /** Non-fatal scan warnings (e.g. unreachable cluster images). */
  warnings?: string[];
  /** SeaweedFS S3 reference to the full cluster-image vulnerability payload. */
  imageVulnerabilitiesRef?: MainVulnScanSpillRef;
};

export type SyncMainVulnFindingsInput = {
  result: MainVulnScanResult;
  remediation?: ReportRemediationV1;
  clusterInventoryUnavailable?: boolean;
};

export type SyncMainVulnFindingsResult = {
  activeCriticalCount: number;
  suppressedCriticalCount: number;
  syncedCount: number;
  /** Fingerprints of findings suppressed in Hub Security (`accepted_risk` or `false_positive`). */
  suppressedFingerprints: string[];
  /** True when Hub Security was reachable and synced. */
  hubSynced: boolean;
};

export const MAIN_VULN_SCAN_REPORT_TYPE = "main-vuln-scan";
export const MAIN_VULN_SCAN_SCHEDULE_ID = "main-vuln-scan-weekly";
export const MAIN_VULN_SCAN_TITLE = "Daily Trivy vulnerability scan of main";

const FINGERPRINT_MAX_LENGTH = 300;

/** Deterministic Hub Security fingerprint for a Trivy vulnerability. */
export function mainVulnFindingFingerprint(
  vulnerability: Pick<
    MainVulnScanVulnerability,
    "vulnerabilityId" | "pkgName" | "target" | "source" | "imageRepo"
  >,
): string {
  const raw =
    vulnerability.source === "image"
      ? `trivy:img:${vulnerability.vulnerabilityId}:${vulnerability.pkgName}:${vulnerability.imageRepo ?? vulnerability.target}`
      : `trivy:fs:${vulnerability.vulnerabilityId}:${vulnerability.pkgName}:${vulnerability.target}`;
  return raw.slice(0, FINGERPRINT_MAX_LENGTH);
}

const SCAN_RECEIPT_ID = "trivy-scan";
const REMEDIATION_RECEIPT_ID = "vuln-remediation";

type Vulnerability = MainVulnScanResult["vulnerabilities"][number];
export type GroupedVulnerability = Vulnerability & { targets: string[] };

/** Repeated lockfiles are affected targets, not additional advisories. */
export function groupVulnerabilities(
  vulnerabilities: readonly Vulnerability[],
): GroupedVulnerability[] {
  const groups = new Map<string, GroupedVulnerability>();
  for (const vulnerability of vulnerabilities) {
    const key = JSON.stringify([
      vulnerability.source ?? "fs",
      vulnerability.imageRepo,
      vulnerability.vulnerabilityId,
      vulnerability.pkgName,
      vulnerability.installedVersion,
      vulnerability.severity,
      vulnerability.fixedVersion,
    ]);
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(key, { ...vulnerability, targets: [vulnerability.target] });
    } else if (!existing.targets.includes(vulnerability.target)) {
      existing.targets.push(vulnerability.target);
    }
  }
  return [...groups.values()].map((group) => ({
    ...group,
    targets: group.targets.sort((left, right) => left.localeCompare(right)),
  }));
}

function findingSummary(
  vulnerability: MainVulnScanResult["vulnerabilities"][number],
): string {
  return `${vulnerability.vulnerabilityId}: ${vulnerability.pkgName}@${vulnerability.installedVersion} (${vulnerability.severity})`;
}

function findingDetail(vulnerability: GroupedVulnerability): string {
  return [
    vulnerability.title,
    vulnerability.source === "image" && vulnerability.imageRepo !== undefined
      ? `Image: ${vulnerability.imageRepo}${vulnerability.imageDigest === undefined ? "" : `@${vulnerability.imageDigest}`}`
      : undefined,
    `Targets (${String(vulnerability.targets.length)}): ${vulnerability.targets.join(", ")}`,
    vulnerability.fixedVersion === undefined
      ? "No fixed version published yet"
      : `Fixed in: ${vulnerability.fixedVersion}`,
    vulnerability.primaryUrl,
  ]
    .filter((part) => part !== undefined)
    .join(" — ");
}

export function countCriticalVulnerabilities(
  result: Pick<
    MainVulnScanResult,
    "vulnerabilities" | "imageVulnerabilitiesRef"
  >,
): number {
  if (result.imageVulnerabilitiesRef === undefined) {
    return groupVulnerabilities(result.vulnerabilities).filter(
      (vulnerability) => vulnerability.severity === "CRITICAL",
    ).length;
  }
  const fsCritical = groupVulnerabilities(
    result.vulnerabilities.filter(
      (vulnerability) => vulnerability.source !== "image",
    ),
  ).filter((vulnerability) => vulnerability.severity === "CRITICAL").length;
  return fsCritical + result.imageVulnerabilitiesRef.criticalGroupCount;
}

/** Trivy severity → report severity. HIGH warns, CRITICAL pages. */
function reportSeverity(severity: "HIGH" | "CRITICAL"): "warning" | "critical" {
  return severity === "CRITICAL" ? "critical" : "warning";
}

function buildVulnRemediationCheckAndEvidence(
  observedAt: string,
  remediation: ReportRemediationV1 | undefined,
): {
  checks: ActivityReportInput["checks"];
  evidence: ActivityReportInput["evidence"];
} {
  return buildScannerRemediationArtifacts({
    observedAt,
    remediation,
    checkId: "vuln-remediation",
    checkLabel: "Automated vulnerability remediation",
    receiptId: REMEDIATION_RECEIPT_ID,
    receiptSource: "Codex SDK vulnerability remediation",
  });
}

function vulnerabilityActions(
  clean: boolean,
  remediation: ReportRemediationV1 | undefined,
): string[] {
  if (clean) return [];
  return remediation?.prUrl === undefined
    ? [
        "Upgrade available fixes and assess advisories without published fixes; retain upstream follow-up for unresolved findings.",
      ]
    : [
        `Review and merge vulnerability remediation PR ${remediation.prUrl}; assess any remaining advisories without published fixes.`,
      ];
}

function resolveScanVerdict(
  clean: boolean,
  critical: number,
  remediation: ReportRemediationV1 | undefined,
): "clear" | "changed" | "attention" {
  if (clean) return "clear";
  const allHighAddressedInPr =
    critical === 0 &&
    remediation?.prUrl !== undefined &&
    (remediation.unresolvedCount ?? 0) === 0;
  return allHighAddressedInPr ? "changed" : "attention";
}

function buildScanHeadline(params: {
  readonly clean: boolean;
  readonly repoSha: string;
  readonly critical: number;
  readonly high: number;
  readonly affectedRows: number;
  readonly prUrl: string | undefined;
}): string {
  const shortSha = params.repoSha.slice(0, 12);
  if (params.clean) {
    return `Trivy found no HIGH/CRITICAL vulnerabilities on main@${shortSha}.`;
  }
  const prSuffix =
    params.prUrl === undefined
      ? ""
      : ` Remediation PR opened for review (${params.prUrl}).`;
  return `Trivy found ${String(params.critical)} CRITICAL and ${String(params.high)} HIGH advisory/package/version combinations across ${String(params.affectedRows)} affected package/target rows on main@${shortSha}.${prSuffix}`;
}

function buildScanLimitations(
  result: MainVulnScanResult,
  remediation: ReportRemediationV1 | undefined,
  inlineImageGroupCount: number,
): string[] {
  const spillRef = result.imageVulnerabilitiesRef;
  return [
    "Scan covers HIGH/CRITICAL vulnerability findings only (scanners=vuln; node_modules and sandbox skipped; .trivyignore applies).",
    ...(spillRef === undefined
      ? []
      : [
          `Full cluster-image vulnerability list (${String(spillRef.groupedCount)} grouped advisories across ${String(spillRef.totalCount)} rows) archived at s3://${spillRef.bucket}/${spillRef.key} for the Reports worker; ${String(inlineImageGroupCount)} fixable image advisories included inline.`,
        ]),
    ...(result.warnings ?? []),
    ...(remediation?.outcome === "partial" && remediation.summary !== undefined
      ? [remediation.summary]
      : []),
  ];
}

export function buildMainVulnScanReport(
  startedAt: string,
  result: MainVulnScanResult,
  remediation?: ReportRemediationV1,
): ActivityReportInput {
  const spillRef = result.imageVulnerabilitiesRef;
  const fsVulnerabilities =
    spillRef === undefined
      ? result.vulnerabilities
      : result.vulnerabilities.filter((v) => v.source !== "image");
  const inlineImageVulnerabilities =
    spillRef === undefined
      ? []
      : result.vulnerabilities.filter((v) => v.source === "image");
  const fsGroups = groupVulnerabilities(fsVulnerabilities);
  const inlineImageGroups = groupVulnerabilities(inlineImageVulnerabilities);
  const groups =
    spillRef === undefined ? fsGroups : [...fsGroups, ...inlineImageGroups];
  const total =
    spillRef === undefined
      ? fsGroups.length
      : fsGroups.length + spillRef.groupedCount;
  const affectedRows =
    spillRef === undefined
      ? result.vulnerabilities.length
      : fsVulnerabilities.length + spillRef.totalCount;
  const critical = countCriticalVulnerabilities(result);
  const high = total - critical;
  const clean = total === 0;
  const verdict = resolveScanVerdict(clean, critical, remediation);
  const remediationArtifacts = buildVulnRemediationCheckAndEvidence(
    result.observedAt,
    remediation,
  );

  return {
    reportType: MAIN_VULN_SCAN_REPORT_TYPE,
    title: MAIN_VULN_SCAN_TITLE,
    scheduleId: MAIN_VULN_SCAN_SCHEDULE_ID,
    startedAt,
    execution: "complete",
    verdict,
    headline: buildScanHeadline({
      clean,
      repoSha: result.repoSha,
      critical,
      high,
      affectedRows,
      prUrl: remediation?.prUrl,
    }),
    checks: [
      {
        id: "trivy-scan-completed",
        label: "Trivy filesystem scan of main completed",
        required: true,
        status: "passed",
        summary: `Scanned main@${result.repoSha.slice(0, 12)} with the warm Woodpecker Trivy DB; ${String(total)} HIGH/CRITICAL advisory/package/version combinations across ${String(affectedRows)} affected package/target rows.`,
        evidenceReceiptIds: [SCAN_RECEIPT_ID],
      },
      ...remediationArtifacts.checks,
    ],
    evidence: [
      {
        id: SCAN_RECEIPT_ID,
        source: "trivy fs (shallow clone of main)",
        observedAt: result.observedAt,
        status: "success",
        command: result.command,
        exitCode: result.exitCode,
        excerpt: result.excerpt,
      },
      ...remediationArtifacts.evidence,
    ],
    findings: groups.map((vulnerability) => ({
      section:
        vulnerability.severity === "CRITICAL"
          ? "Critical vulnerabilities"
          : "High vulnerabilities",
      severity: reportSeverity(vulnerability.severity),
      summary: findingSummary(vulnerability),
      detail: findingDetail(vulnerability),
      evidenceReceiptIds: [SCAN_RECEIPT_ID],
    })),
    limitations: buildScanLimitations(
      result,
      remediation,
      inlineImageGroups.length,
    ),
    actions: vulnerabilityActions(clean, remediation),
    ...(remediation === undefined ? {} : { remediation }),
    provenance: {
      source: "https://github.com/shepherdjerred/monorepo",
      repoSha: result.repoSha,
    },
  };
}

export function buildMainVulnScanFailureReport(
  startedAt: string,
  observedAt: string,
  error: unknown,
): ActivityReportInput {
  const message = error instanceof Error ? error.message : String(error);
  return {
    reportType: MAIN_VULN_SCAN_REPORT_TYPE,
    title: MAIN_VULN_SCAN_TITLE,
    scheduleId: MAIN_VULN_SCAN_SCHEDULE_ID,
    startedAt,
    execution: "failed",
    verdict: "inconclusive",
    headline: "The Trivy scan of main failed; no vulnerability verdict.",
    checks: [
      {
        id: "trivy-scan-completed",
        label: "Trivy filesystem scan of main completed",
        required: true,
        status: "failed",
        summary: message,
        evidenceReceiptIds: ["scan-failure"],
      },
    ],
    evidence: [
      {
        id: "scan-failure",
        source: "main vulnerability scan workflow",
        observedAt,
        status: "failure",
        excerpt: message.slice(0, 2000),
      },
    ],
    findings: [],
    limitations: [
      "The clone or Trivy scan did not produce a parseable report.",
    ],
    actions: ["Inspect the failed activity and rerun the schedule."],
    provenance: { source: "https://github.com/shepherdjerred/monorepo" },
  };
}
