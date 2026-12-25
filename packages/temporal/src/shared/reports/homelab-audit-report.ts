import type {
  ActivityReportInput,
  ReportCheckV1,
  ReportEnvelopeV1,
  ReportEvidenceReceiptV1,
} from "#shared/reports/report.ts";

export type HomelabAuditCollection = {
  startedAt: string;
  completedAt: string;
  checks: ReportCheckV1[];
  evidence: ReportEvidenceReceiptV1[];
  findings: ReportEnvelopeV1["findings"];
  limitations: string[];
};

export function buildHomelabAuditReport(
  collection: HomelabAuditCollection,
  synthesis: string | undefined,
): ActivityReportInput {
  const complete = collection.checks
    .filter((check) => check.required)
    .every((check) => check.status === "passed");
  const critical = collection.findings.filter(
    (finding) => finding.severity === "critical",
  ).length;
  const warnings = collection.findings.filter(
    (finding) => finding.severity === "warning",
  ).length;
  return {
    reportType: "homelab-audit",
    title: "Daily homelab audit",
    scheduleId: "homelab-audit-daily",
    startedAt: collection.startedAt,
    execution: complete ? "complete" : "partial",
    verdict:
      critical + warnings === 0
        ? complete
          ? "clear"
          : "inconclusive"
        : "attention",
    headline: complete
      ? `${critical.toString()} critical and ${warnings.toString()} warning findings across six completed checks.`
      : `${collection.limitations.length.toString()} required checks failed; no clean conclusion was made.`,
    checks: collection.checks,
    evidence: collection.evidence,
    findings: collection.findings,
    limitations: collection.limitations,
    actions: collection.findings
      .filter((finding) => finding.severity !== "info")
      .map((finding) => `Review: ${finding.summary}`),
    ...(synthesis === undefined ? {} : { synthesis }),
    provenance: {
      source:
        "typed Prometheus, Alerts, Temporal, Kubernetes, ArgoCD, and CI collectors",
      windowStart: collection.startedAt,
      windowEnd: collection.completedAt,
      query: "current health plus Temporal/CI 24-hour failure windows",
    },
  };
}
