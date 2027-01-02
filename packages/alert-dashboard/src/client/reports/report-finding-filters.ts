import type { ReportFindingV1 } from "@shepherdjerred/ops-model/reports/report-envelope.ts";
export type FindingStateFilter =
  | "all"
  | "active"
  | "observing"
  | "recovered"
  | "suppressed";
export type FindingSeverityFilter = "all" | "critical" | "warning" | "info";

export const FINDING_STATES: readonly {
  readonly id: FindingStateFilter;
  readonly label: string;
}[] = [
  { id: "all", label: "All states" },
  { id: "active", label: "Active" },
  { id: "observing", label: "Observing" },
  { id: "recovered", label: "Recovered" },
  { id: "suppressed", label: "Suppressed" },
];

export const FINDING_SEVERITIES: readonly {
  readonly id: FindingSeverityFilter;
  readonly label: string;
}[] = [
  { id: "all", label: "All severities" },
  { id: "critical", label: "Critical" },
  { id: "warning", label: "Warning" },
  { id: "info", label: "Info" },
];

export function normalizedFindingState(
  finding: ReportFindingV1,
): Exclude<FindingStateFilter, "all"> {
  return finding.state ?? "active";
}

export function findingSeverityToOps(
  severity: ReportFindingV1["severity"],
): "error" | "warning" | "info" {
  return severity === "critical" ? "error" : severity;
}
