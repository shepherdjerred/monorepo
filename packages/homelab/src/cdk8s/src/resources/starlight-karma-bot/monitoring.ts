import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

const STAGES = ["beta", "prod"] as const;

function stageRuleGroup(
  stage: (typeof STAGES)[number],
): PrometheusRuleSpecGroups {
  const namespace = `starlight-karma-bot-${stage}`;
  const deployment = `${namespace}-starlight-karma-bot-backend`;
  const replicas = `kube_deployment_status_replicas_available{namespace="${namespace}",deployment="${deployment}"}`;
  const metricsUp = `up{namespace="${namespace}",service="starlight-karma-bot-metrics"}`;
  const restarts = `kube_pod_container_status_restarts_total{namespace="${namespace}"}`;

  return {
    name: `starlight-karma-bot-${stage}`,
    rules: [
      {
        alert: "StarlightKarmaBotDown",
        annotations: {
          summary: escapePrometheusTemplate(
            `Starlight Karma Bot ${stage} has no available replicas`,
          ),
          description: escapePrometheusTemplate(
            `Deployment ${deployment} in namespace ${namespace} has had zero available replicas for 3 minutes, so the Discord bot is offline or failing its /live or /ready health probes. Check pod logs, Discord gateway connectivity, and recent releases.`,
          ),
        },
        expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
          `(${replicas} < 1) or absent(${replicas})`,
        ),
        for: "3m",
        labels: {
          severity: "critical",
          environment: stage,
        },
      },
      {
        alert: "StarlightKarmaBotCrashLooping",
        annotations: {
          summary: escapePrometheusTemplate(
            `Starlight Karma Bot ${stage} is restarting repeatedly`,
          ),
          description: escapePrometheusTemplate(
            `Containers in namespace ${namespace} restarted {{ $value | humanize }} times over the last 15 minutes, indicating a crash loop, OOM kill, or failing /live probe. Inspect pod events and logs in ${namespace}.`,
          ),
        },
        expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
          `sum(increase(${restarts}[15m])) >= 2`,
        ),
        for: "2m",
        labels: {
          severity: "warning",
          environment: stage,
        },
      },
      {
        alert: "StarlightKarmaBotMetricsDown",
        annotations: {
          summary: escapePrometheusTemplate(
            `Starlight Karma Bot ${stage} metrics endpoint is down`,
          ),
          description: escapePrometheusTemplate(
            `Prometheus cannot scrape starlight-karma-bot-metrics in namespace ${namespace} for 3 minutes, blinding health monitoring for the bot. Check the pod health HTTP server on port 8000 and ServiceMonitor configuration.`,
          ),
        },
        expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
          `(max(${metricsUp}) == 0) or absent(${metricsUp})`,
        ),
        for: "3m",
        labels: {
          severity: "warning",
          environment: stage,
        },
      },
    ],
  };
}

export function getStarlightKarmaBotRuleGroups(): PrometheusRuleSpecGroups[] {
  return STAGES.map((stage) => stageRuleGroup(stage));
}
