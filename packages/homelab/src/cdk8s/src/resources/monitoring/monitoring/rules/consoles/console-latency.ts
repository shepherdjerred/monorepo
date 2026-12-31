import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

type Rule = NonNullable<PrometheusRuleSpecGroups["rules"]>[number];

/** p95 HTTP latency threshold in seconds before alerting on a console route. */
export const CONSOLE_P95_LATENCY_THRESHOLD_SECONDS = 1.5;

/**
 * Minimum request volume over 10 minutes before alerting on p95 latency, so
 * idle routes with an isolated slow cold-start request do not page.
 */
export const CONSOLE_LATENCY_MIN_REQUESTS = 20;

/**
 * Minimum console telemetry drops / unknown-event issues over 15 minutes before
 * emitting an informational alert.
 */
export const CONSOLE_TELEMETRY_ISSUES_THRESHOLD = 25;

const LATENCY_ROUTE_FILTER =
  'service!="", route!="", route!="static", route!="spa", route!="unmatched"';

function buildConsoleLatencyRules(): Rule[] {
  return [
    {
      alert: "ConsoleHighLatency",
      annotations: {
        summary: escapePrometheusTemplate(
          "{{ $labels.service }} route {{ $labels.route }} has high p95 latency",
        ),
        description: escapePrometheusTemplate(
          `{{ $labels.service }} route {{ $labels.route }} has a p95 HTTP latency of {{ $value | printf "%.2f" }}s over the last 10 minutes (threshold: ${String(CONSOLE_P95_LATENCY_THRESHOLD_SECONDS)}s across at least ${String(CONSOLE_LATENCY_MIN_REQUESTS)} requests). Check recent deploys, slow database queries, and upstream dependencies.`,
        ),
      },
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `histogram_quantile(0.95, sum by (service, route, le) (rate({__name__=~".+_http_request_duration_seconds_bucket", ${LATENCY_ROUTE_FILTER}}[10m]))) > ${String(CONSOLE_P95_LATENCY_THRESHOLD_SECONDS)} and on (service, route) sum by (service, route) (increase({__name__=~".+_http_request_duration_seconds_count", ${LATENCY_ROUTE_FILTER}}[10m])) >= ${String(CONSOLE_LATENCY_MIN_REQUESTS)}`,
      ),
      for: "15m",
      labels: { severity: "warning" },
    },
  ];
}

function buildConsoleTelemetryRules(): Rule[] {
  return [
    {
      alert: "ConsoleTelemetryIssuesElevated",
      annotations: {
        summary: escapePrometheusTemplate(
          "{{ $labels.console }} console telemetry issues ({{ $labels.reason }})",
        ),
        description: escapePrometheusTemplate(
          `Analytics recorded {{ $value | printf "%.0f" }} console telemetry issues for {{ $labels.console }} (reason: {{ $labels.reason }}) over the last 15 minutes (threshold: ${String(CONSOLE_TELEMETRY_ISSUES_THRESHOLD)}). Check analytics ingest logs and console telemetry client schemas.`,
        ),
      },
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `sum by (console, reason) (increase(analytics_console_telemetry_issues_total[15m])) >= ${String(CONSOLE_TELEMETRY_ISSUES_THRESHOLD)}`,
      ),
      for: "15m",
      labels: { severity: "info" },
    },
  ];
}

/**
 * First-party console p95 HTTP latency and console telemetry issue rules.
 *
 * All rules start at `warning` or `info` and are deliberately excluded from
 * `INCIDENT_ALERTNAMES` until they have proved quiet in production.
 */
export function getConsoleLatencyRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "first-party-consoles-latency",
      rules: buildConsoleLatencyRules(),
    },
    {
      name: "first-party-consoles-telemetry",
      rules: buildConsoleTelemetryRules(),
    },
  ];
}
