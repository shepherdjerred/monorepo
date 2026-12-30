import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

/**
 * Rejections caused by a virtual key running into a limit. The metric also counts
 * kill-switch, ACL and disabled-key refusals, which are policy working as set.
 */
export const LLM_GATEWAY_LIMIT_REASONS = [
  "budget_daily",
  "budget_weekly",
  "budget_monthly",
  "budget_provider",
  "budget_global",
  "rpm_limit",
  "tpm_limit",
] as const;

/**
 * LLM Gateway hard-limit utilization ratios (0.0 to 1.0+) that trigger
 * early-warning alerts before hard budget rejections begin.
 */
export const LLM_GATEWAY_BUDGET_WARNING_RATIO = 0.75;
export const LLM_GATEWAY_BUDGET_CRITICAL_RATIO = 0.9;

const GATEWAY_BUDGET_UTILIZATION_RATIO =
  "max by (scope, target, period) (gateway_budget_utilization_ratio)";

type LlmRule = NonNullable<PrometheusRuleSpecGroups["rules"]>[number];

/** Early-warning alerts for LLM Gateway soft limits and hard-limit utilization tiers. */
export const llmGatewayBudgetRules: LlmRule[] = [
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
