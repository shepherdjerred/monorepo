import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

type Rule = NonNullable<PrometheusRuleSpecGroups["rules"]>[number];

/** A scheduled report has no fresh receipt. */
export function temporalReportHeartbeatStaleRule(): Rule {
  return {
    // Freshness state encoding: 2 = pending activation, 1 = fresh,
    // 0 = stale or missing receipt, -1 = absent, paused, or unregistered.
    alert: "TemporalReportHeartbeatStale",
    annotations: {
      summary: escapePrometheusTemplate(
        "Scheduled report {{ $labels.schedule_id }} is stale or missing",
      ),
      description: escapePrometheusTemplate(
        "Report schedule {{ $labels.schedule_id }} reported freshness state {{ $value }} (below 1 means stale, missing, or paused), so expected report outputs are overdue. Inspect accepted S3 report receipts and check the schedule in the Temporal UI without disabling it.",
      ),
    },
    expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
      "max by (schedule_id, temporal_namespace) (temporal_report_freshness_state) < 1",
    ),
    for: "15m",
    keepFiringFor: "10m",
    labels: { severity: "warning" },
  };
}
