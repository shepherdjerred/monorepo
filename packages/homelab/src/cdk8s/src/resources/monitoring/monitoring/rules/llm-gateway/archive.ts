import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

/**
 * Reasons that mean a memory limit of the gateway was reached. `too_long` is
 * left out: a session over 8 MiB is always cut, whatever the load.
 */
export const LLM_GATEWAY_BODY_CUT_REASONS = [
  "archive_full",
  "capture_full",
  "unparsed",
] as const;

export const llmGatewayArchiveBodiesCutRule: NonNullable<
  PrometheusRuleSpecGroups["rules"]
>[number] = {
  alert: "LlmGatewayArchiveBodiesCut",
  expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
    `sum by (reason) (increase(gateway_archive_body_cuts_total{reason=~"${LLM_GATEWAY_BODY_CUT_REASONS.join("|")}"}[1h])) > 0`,
  ),
  labels: { severity: "warning", category: "llm" },
  annotations: {
    summary: escapePrometheusTemplate(
      "LLM Gateway archived incomplete bodies ({{ $labels.reason }})",
    ),
    description: escapePrometheusTemplate(
      "LLM Gateway archived {{ $value | humanize }} bodies shortened, as unparsed text or not at all in the last hour. Usage and cost are still recorded. capture_full and archive_full mean that 64 MiB per pod was not enough for the traffic: compare pod memory with its limit before raising CAPTURE_BUDGET_BYTES or MAX_KIB. unparsed means that a client sent or received unusually dense JSON.",
    ),
  },
};
