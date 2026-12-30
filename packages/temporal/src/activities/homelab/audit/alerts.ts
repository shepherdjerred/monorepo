import { createHash } from "node:crypto";
import { z } from "zod/v4";
import type { ReportEnvelopeV1 } from "#shared/reports/report.ts";

type Finding = ReportEnvelopeV1["findings"][number];

export const AuditAlertOccurrenceSchema = z.object({
  id: z.string(),
  alertname: z.string(),
  namespace: z.string().nullable(),
  severity: z.enum(["critical", "warning", "info", "unknown"]),
  summary: z.string(),
  lifecycleState: z.literal("open"),
  suppressionState: z.enum(["none", "silenced", "inhibited", "unprocessed"]),
  labels: z.record(z.string(), z.string()),
});

const PrometheusAlertSchema = z.object({
  metric: z
    .object({
      alertname: z.string(),
      severity: z.string().optional(),
    })
    .catchall(z.string()),
});

const IGNORED_PROMETHEUS_LABELS = new Set([
  "__name__",
  "alertstate",
  "prometheus",
  "prometheus_replica",
]);

function alertIdentity(labels: Record<string, string>): string {
  // Alertmanager adds HA routing labels; ALERTS adds its series metadata.
  // Keep all condition labels, including pod/workload/instance, so distinct
  // causes are never merged merely because their alert names match.
  const identity = Object.entries(labels)
    .filter(([key]) => !IGNORED_PROMETHEUS_LABELS.has(key))
    .toSorted(([left], [right]) => left.localeCompare(right));
  return `alert:${createHash("sha256").update(JSON.stringify(identity)).digest("hex")}`;
}

function compactMetricDetail(metric: Record<string, string>): string {
  const filtered = Object.fromEntries(
    Object.entries(metric).filter(
      ([key]) => !IGNORED_PROMETHEUS_LABELS.has(key),
    ),
  );
  return JSON.stringify(filtered).slice(0, 600);
}

function severity(
  value: string | undefined,
  alertname: string,
): Finding["severity"] {
  if (alertname === "Watchdog" || alertname === "InfoInhibitor") return "info";
  if (value === "critical" || value === "error") return "critical";
  return value === "info" || value === "none" ? "info" : "warning";
}

export function interpretPrometheusAlerts(result: readonly unknown[]): {
  summary: string;
  findings: Finding[];
} {
  const alerts = z.array(PrometheusAlertSchema).parse(result);
  return {
    summary: `${alerts.length.toString()} firing series (severity preserved)`,
    findings: alerts.map(({ metric }) => ({
      id: alertIdentity(metric),
      state: "active",
      severity: severity(metric.severity, metric.alertname),
      summary: `${metric.alertname}: firing`,
      detail: compactMetricDetail(metric),
      evidenceReceiptIds: [],
    })),
  };
}

export function interpretAlertOccurrences(
  alerts: z.infer<typeof AuditAlertOccurrenceSchema>[],
): {
  summary: string;
  findings: Finding[];
} {
  const suppressed = alerts.filter(
    (alert) =>
      alert.suppressionState === "silenced" ||
      alert.suppressionState === "inhibited",
  ).length;
  return {
    summary: `${alerts.length.toString()} open occurrences; ${suppressed.toString()} suppressed`,
    findings: alerts.map((alert) => {
      const isSuppressed =
        alert.suppressionState === "silenced" ||
        alert.suppressionState === "inhibited";
      return {
        id: alertIdentity(alert.labels),
        state: isSuppressed ? "suppressed" : "active",
        severity: isSuppressed
          ? "info"
          : severity(alert.severity, alert.alertname),
        summary: `${alert.alertname}: ${alert.summary}`,
        detail: `id=${alert.id}; namespace=${alert.namespace ?? "none"}; sourceSeverity=${alert.severity}; suppression=${alert.suppressionState}`,
        evidenceReceiptIds: [],
      };
    }),
  };
}

/** Ledger findings follow Prometheus and supply the authoritative suppression state. */
export function deduplicateAuditFindings(findings: Finding[]): Finding[] {
  const unique = new Map<string, Finding>();
  const unkeyed: Finding[] = [];
  for (const finding of findings) {
    if (finding.id === undefined) {
      unkeyed.push(finding);
      continue;
    }
    const previous = unique.get(finding.id);
    unique.set(finding.id, {
      ...finding,
      evidenceReceiptIds: [
        ...new Set([
          ...(previous?.evidenceReceiptIds ?? []),
          ...finding.evidenceReceiptIds,
        ]),
      ],
    });
  }
  return [...unique.values(), ...unkeyed];
}

const MAX_AUDIT_FINDINGS = 200;
const MAX_FINDING_DETAIL_CHARS = 1000;
const FINDING_SEVERITY_RANK: Record<Finding["severity"], number> = {
  critical: 0,
  warning: 1,
  info: 2,
};

/**
 * Keeps `collectHomelabAuditEvidence` comfortably below Temporal's 512 KB
 * payload warning threshold even during alert or workload storms, retaining
 * highest-severity findings first and summarizing any trimmed tail.
 */
export function trimAuditFindings(
  findings: readonly Finding[],
  maxFindings = MAX_AUDIT_FINDINGS,
): Finding[] {
  const bounded = findings.map((finding) =>
    finding.detail !== undefined &&
    finding.detail.length > MAX_FINDING_DETAIL_CHARS
      ? {
          ...finding,
          detail: `${finding.detail.slice(0, MAX_FINDING_DETAIL_CHARS - 1)}…`,
        }
      : finding,
  );
  if (bounded.length <= maxFindings) {
    return bounded;
  }
  const ranked = bounded
    .map((finding, index) => ({ finding, index }))
    .toSorted(
      (left, right) =>
        FINDING_SEVERITY_RANK[left.finding.severity] -
          FINDING_SEVERITY_RANK[right.finding.severity] ||
        left.index - right.index,
    );
  const keepCount = Math.max(0, maxFindings - 1);
  const kept = ranked.slice(0, keepCount).map(({ finding }) => finding);
  const omitted = ranked.slice(keepCount).map(({ finding }) => finding);
  const omittedCritical = omitted.filter(
    (finding) => finding.severity === "critical",
  ).length;
  const omittedWarning = omitted.filter(
    (finding) => finding.severity === "warning",
  ).length;
  const omittedInfo = omitted.length - omittedCritical - omittedWarning;
  return [
    ...kept,
    {
      id: "homelab-audit/findings-trimmed",
      severity:
        omittedCritical > 0
          ? "critical"
          : omittedWarning > 0
            ? "warning"
            : "info",
      summary: `${omitted.length.toString()} additional audit findings omitted to stay within payload bounds`,
      detail: `Omitted breakdown: critical=${omittedCritical.toString()}, warning=${omittedWarning.toString()}, info=${omittedInfo.toString()}`,
      evidenceReceiptIds: [],
    },
  ];
}
