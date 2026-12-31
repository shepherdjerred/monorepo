import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

export function getFinanceRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "finance-sources",
      rules: [
        {
          alert: "FinanceSourceNeedsLogin",
          annotations: {
            summary: escapePrometheusTemplate(
              "Finance lost its login to {{ $labels.source }}",
            ),
            description: escapePrometheusTemplate(
              "{{ $labels.source }} stopped sharing data through {{ $labels.provider }}, so its balances are frozen. Use the reconnect option there, not a new connection: a new one gets new account IDs. The Sources page in Finance shows the exact message.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            'finance_source_status{status="needs_login"} == 1',
          ),
          for: "1h",
          labels: { severity: "warning" },
        },
        {
          // Sources sync daily, so this is at least two missed days.
          alert: "FinanceSourceOutOfDate",
          annotations: {
            summary: escapePrometheusTemplate(
              "Finance has no recent data from {{ $labels.source }}",
            ),
            description: escapePrometheusTemplate(
              "{{ $labels.source }} ({{ $labels.provider }}) is {{ $labels.status }}. Check the Sources page in Finance, then the finance-daily-pipeline Temporal schedule.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            'finance_source_status{status=~"stale|failing|not_configured"} == 1',
          ),
          for: "26h",
          labels: { severity: "warning" },
        },
        {
          alert: "FinanceSourceStatusMissing",
          annotations: {
            summary: "Finance does not report the state of its sources",
            description:
              "The finance_source_status metric is missing, so a broken login would go unnoticed. Check the finance pod and its database.",
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            "absent(finance_source_status)",
          ),
          for: "30m",
          labels: { severity: "warning" },
        },
      ],
    },
  ];
}
