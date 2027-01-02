import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/rules/shared.ts";

type LlmRule = NonNullable<PrometheusRuleSpecGroups["rules"]>[number];

/**
 * LLM Gateway hard-limit utilization ratios (0.0 to 1.0+) that trigger
 * early-warning alerts before hard budget rejections begin.
 */
export const LLM_GATEWAY_BUDGET_WARNING_RATIO = 0.75;
export const LLM_GATEWAY_BUDGET_CRITICAL_RATIO = 0.9;

const GATEWAY_BUDGET_UTILIZATION_RATIO =
  "max by (scope, target, period) (gateway_budget_utilization_ratio)";

/** Early-warning alerts for LLM Gateway soft limits and hard-limit utilization tiers. */
export const llmGatewayBudgetRules: LlmRule[] = [
  {
    alert: "LlmSubscriptionCreditWarning",
    expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
      `max by (provider, reason) (llm_subscription_credit_warning{namespace="temporal",container="temporal-billing-worker"}) > 0`,
    ),
    for: "5m",
    labels: { severity: "warning", category: "llm" },
    annotations: {
      summary: escapePrometheusTemplate(
        "{{ $labels.provider }} subscription credits need attention ({{ $labels.reason }})",
      ),
      description:
        "Check Hub Spend & Credits for the renewal date, estimated purchased balance use and latest provider observation. Verify the console balance before changing limits.",
    },
  },
  {
    alert: "LlmGatewayBudgetSoftLimitExceeded",
    expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
      "sum by (provider, caller, scope, period) (increase(gateway_budget_soft_limit_exceeded_total[15m])) > 0",
    ),
    labels: { severity: "warning", category: "llm" },
    annotations: {
      summary: escapePrometheusTemplate(
        "LLM Gateway {{ $labels.caller }} exceeded {{ $labels.provider }} soft budget",
      ),
      description: escapePrometheusTemplate(
        "LLM Gateway admitted {{ $value | humanize }} requests from {{ $labels.caller }} to {{ $labels.provider }} in the last 15 minutes while above the {{ $labels.scope }} {{ $labels.period }} soft budget limit. Inspect spend and limits in Hub Ops AI and the LLM Gateway row on the AI Provider dashboard before hard rejections begin.",
      ),
    },
  },
  {
    alert: "LlmGatewayBudgetUtilizationHigh",
    expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
      `${GATEWAY_BUDGET_UTILIZATION_RATIO} >= ${LLM_GATEWAY_BUDGET_WARNING_RATIO.toString()} and ${GATEWAY_BUDGET_UTILIZATION_RATIO} < ${LLM_GATEWAY_BUDGET_CRITICAL_RATIO.toString()}`,
    ),
    for: "5m",
    labels: { severity: "warning", category: "llm" },
    annotations: {
      summary: escapePrometheusTemplate(
        "LLM Gateway {{ $labels.target }} {{ $labels.period }} budget reached 75%",
      ),
      description: escapePrometheusTemplate(
        "LLM Gateway {{ $labels.scope }} {{ $labels.period }} budget for {{ $labels.target }} reached {{ $value | humanizePercentage }} of its hard limit. Inspect spend and limits in Hub Ops AI and the LLM Gateway row on the AI Provider dashboard before hard rejections begin.",
      ),
    },
  },
  {
    alert: "LlmGatewayBudgetUtilizationCritical",
    expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
      `${GATEWAY_BUDGET_UTILIZATION_RATIO} >= ${LLM_GATEWAY_BUDGET_CRITICAL_RATIO.toString()}`,
    ),
    for: "5m",
    labels: { severity: "critical", category: "llm" },
    annotations: {
      summary: escapePrometheusTemplate(
        "LLM Gateway {{ $labels.target }} {{ $labels.period }} budget reached 90%",
      ),
      description: escapePrometheusTemplate(
        "LLM Gateway {{ $labels.scope }} {{ $labels.period }} budget for {{ $labels.target }} reached {{ $value | humanizePercentage }} of its hard limit and is about to reject requests. Inspect spend and limits in Hub Ops AI or raise the cap immediately.",
      ),
    },
  },
];

/** The window outlasts the time between two daily checks, so the alert stays until one passes. */
export const llmGatewayBudgetTotalsWrongRule: LlmRule = {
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
