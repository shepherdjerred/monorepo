import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";

const infra = '{namespace="temporal",container="temporal-infra-worker"}';
const lastSuccess = `last_over_time(temporal_analytics_pinterest_last_success_timestamp_seconds${infra}[48h])`;
const lastSuccessByAccount = `max by (ad_account_id) (${lastSuccess})`;
const freshReplica = `(${lastSuccess} == on (ad_account_id) group_left ${lastSuccessByAccount}) > time() - 129600`;

function latestCampaignMetric(metric: string): string {
  return `max by (ad_account_id) (last_over_time(temporal_analytics_${metric}${infra}[48h]) and (${freshReplica}))`;
}

export function getPinterestAdsRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "pinterest-ads",
      rules: [
        {
          record: "pinterest_ads_last_success_timestamp_seconds",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            lastSuccessByAccount,
          ),
        },
        ...["spend_usd_30d", "impressions_30d", "clicks_30d"].map((metric) => ({
          record: `pinterest_ads_${metric}`,
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            latestCampaignMetric(`pinterest_${metric}`),
          ),
        })),
        {
          alert: "PinterestAdsSyncStale",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            `(time() - ${lastSuccessByAccount} >= 129600) or absent(${lastSuccessByAccount})`,
          ),
          labels: { severity: "warning", category: "external" },
          annotations: {
            summary: "Pinterest Ads sync is stale",
            description:
              "The latest 30-day Pinterest Ads campaign data has not been accepted by Analytics in 36 hours. Check the analytics-pinterest-sync Temporal Schedule and the infra worker logs.",
          },
        },
      ],
    },
  ];
}
