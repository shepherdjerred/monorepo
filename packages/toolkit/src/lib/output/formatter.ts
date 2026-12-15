import type { HealthReport, HealthStatus } from "#lib/github/types.ts";
import { formatStaleBaseLine } from "#lib/ci/stale-base/evaluate.ts";

function getStatusEmoji(status: HealthStatus): string {
  switch (status) {
    case "HEALTHY":
      return "\u{2705}";
    case "UNHEALTHY":
      return "\u{274C}";
    case "PENDING":
      return "\u{23F3}";
  }
}

function getStatusText(status: HealthStatus): string {
  switch (status) {
    case "HEALTHY":
      return "HEALTHY";
    case "UNHEALTHY":
      return "UNHEALTHY";
    case "PENDING":
      return "PENDING";
  }
}

function formatStatusSummary(report: HealthReport): string {
  const unhealthyCount = report.checks.filter(
    (c) => c.status === "UNHEALTHY",
  ).length;
  const pendingCount = report.checks.filter(
    (c) => c.status === "PENDING",
  ).length;
  const base = `### Status: ${getStatusEmoji(report.overallStatus)} ${getStatusText(report.overallStatus)}`;
  if (unhealthyCount > 0) {
    return `${base} (${String(unhealthyCount)} issue${unhealthyCount > 1 ? "s" : ""})`;
  }
  if (pendingCount > 0) {
    return `${base} (${String(pendingCount)} pending)`;
  }
  return base;
}

function formatCheckSection(check: HealthReport["checks"][number]): string[] {
  const lines = [
    `### ${check.name}: ${getStatusEmoji(check.status)} ${getStatusText(check.status)}`,
    ...check.details.map((detail) => `- ${detail}`),
  ];
  if (check.commands != null && check.commands.length > 0) {
    lines.push("", "To investigate:", "```bash", ...check.commands, "```");
  }
  lines.push("");
  return lines;
}

export function formatHealthReport(report: HealthReport): string {
  const lines: string[] = [
    `## PR Health Report: #${String(report.prNumber)}`,
    "",
    `**URL:** ${report.prUrl}`,
  ];
  if (report.staleBase !== undefined) {
    lines.push(`**Base Freshness:** ${formatStaleBaseLine(report.staleBase)}`);
  }
  lines.push("", formatStatusSummary(report), "");

  for (const check of report.checks) {
    lines.push(...formatCheckSection(check));
  }

  if (report.nextSteps.length > 0) {
    lines.push("### Next Steps");
    for (const [i, step] of report.nextSteps.entries()) {
      lines.push(`${String(i + 1)}. ${step}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

export function formatJson(data: unknown): string {
  return JSON.stringify(data, null, 2);
}

/**
 * Loudly announce degraded behavior on stderr. Degradation must never be
 * silent (or gated behind --verbose): the user should always know when a
 * command ran with reduced capability and how to restore it.
 */
export function printDegradationWarning(
  context: string,
  message: string,
): void {
  console.error(`[${context}] DEGRADED: ${message}`);
}
