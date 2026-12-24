import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

/** The window outlasts the time between two daily checks, so the alert stays until one passes. */
export const llmGatewayBudgetTotalsWrongRule: NonNullable<
  PrometheusRuleSpecGroups["rules"]
>[number] = {
  alert: "LlmGatewayBudgetTotalsWrong",
  expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
    "sum(increase(llm_budget_totals_mismatches_total[26h])) > 0",
  ),
  labels: { severity: "warning", category: "llm" },
  annotations: {
    summary: "LLM Gateway budgets read wrong daily totals",
    description: escapePrometheusTemplate(
      "The daily check found about {{ $value | humanize }} daily spend totals that differ from the recorded turns, so budgets may admit or refuse the wrong requests. Nothing was corrected. GET /admin/v1/budgets/totals-check lists them. The section Daily totals in packages/llm-gateway/README.md says how to make budgets add up every turn again and how to rebuild the totals.",
    ),
  },
};
