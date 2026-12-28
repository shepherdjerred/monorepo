import {
  type PrometheusRuleSpecGroups,
  PrometheusRuleSpecGroupsRulesExpr,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";

const expr = (query: string) =>
  PrometheusRuleSpecGroupsRulesExpr.fromString(query);
const observation =
  "last_over_time(cloudflare_r2_last_success_timestamp_seconds[12h])";
const latest = `(${observation} == on (provider) group_left max by (provider) (${observation})) and (time() - ${observation} <= 43200)`;

function fromLatestPoll(metric: string, labels: string): string {
  return `max by (${labels}) (last_over_time(${metric}[12h]) and on (job, instance) (${latest}))`;
}

export function getR2CostRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "r2-cost.rules",
      rules: [
        {
          record: "r2:usage_last_success_timestamp_seconds",
          expr: expr(`max by (provider) (${observation})`),
        },
        {
          record: "r2:storage_bytes",
          expr: expr(fromLatestPoll("cloudflare_r2_storage_bytes", "bucket")),
        },
        {
          record: "r2:objects",
          expr: expr(fromLatestPoll("cloudflare_r2_objects", "bucket")),
        },
        {
          record: "r2:operations_30d",
          expr: expr(
            fromLatestPoll(
              "cloudflare_r2_operations_30d",
              "bucket, class, scope",
            ),
          ),
        },
        {
          record: "r2:estimated_monthly_cost_usd",
          expr: expr(
            fromLatestPoll(
              "cloudflare_r2_estimated_monthly_cost_usd",
              "provider",
            ),
          ),
        },
        {
          alert: "R2UsageMetricsStale",
          expr: expr(
            `(time() - r2:usage_last_success_timestamp_seconds > 43200) or absent(r2:usage_last_success_timestamp_seconds)`,
          ),
          for: "1h",
          labels: { severity: "warning", category: "billing" },
          annotations: {
            summary: "Cloudflare R2 usage metrics are stale",
            description:
              "No successful R2 usage collection in 12 hours. Check the R2 Temporal Schedule and Cloudflare analytics access.",
          },
        },
        {
          alert: "R2EstimatedMonthlyCostHigh",
          expr: expr("r2:estimated_monthly_cost_usd > 10"),
          for: "30m",
          labels: { severity: "warning", category: "billing" },
          annotations: {
            summary: "Cloudflare R2 estimated monthly cost is above $10",
            description:
              "Review bucket storage and Class A and B operations in Grafana.",
          },
        },
        {
          alert: "R2EstimatedMonthlyCostGrowing",
          expr: expr(
            "r2:estimated_monthly_cost_usd - (r2:estimated_monthly_cost_usd offset 7d) > 2",
          ),
          for: "30m",
          labels: { severity: "warning", category: "billing" },
          annotations: {
            summary:
              "Cloudflare R2 monthly cost estimate rose by more than $2 in seven days",
            description:
              "Compare bucket storage and operation counts with the previous week.",
          },
        },
      ],
    },
  ];
}
