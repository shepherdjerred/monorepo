import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

/**
 * Stored archive bytes over `CHARTS_QUOTA_BYTES`. A rollout runs two pods on
 * one volume, so `max` keeps one series. The thresholds are the ones the
 * console's quota meter colours (`quotaMeterState` in `packages/charts`).
 */
const QUOTA_RATIO = "max(charts_storage_bytes / charts_quota_bytes)";

/**
 * Each pod reads the flag every minute; `min` reports either pod of a rollout.
 * The last-read time catches a reader that stopped, and `absent` a metric that
 * is gone. The gauges start at 0, so the alert's hold also covers startup.
 */
const LAST_READ = "charts_quota_flag_last_read_timestamp_seconds";
const FLAG_UNREADABLE = `min(charts_quota_flag_readable) == 0 or time() - min(${LAST_READ}) > 300 or absent(${LAST_READ})`;

const ACCEPTED_UNCHECKED =
  'sum(increase(charts_over_quota_uploads_total{decision="accepted_flag_unavailable"}[1h])) > 0';

const FLAG_REMEDY =
  "Check that the Flags service is healthy, that charts/prod has the flag charts-quota-enforcement-enabled, and that the Charts pod can reach Flags. The Charts log has the error.";

const REMEDY =
  "Raise CHARTS_QUOTA_BYTES and the charts-data volume together in cdk8s. Do not delete stored charts: Delivery needs them for rollback. If uploads are already refused, first turn off charts-quota-enforcement-enabled in charts/prod and rerun the newest main pipeline.";

export function getChartsRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "charts-storage-quota",
      rules: [
        {
          alert: "ChartsStorageQuotaHigh",
          annotations: {
            summary: "Helm chart storage is above 75% of its quota",
            description: escapePrometheusTemplate(
              `Charts has used {{ $value | humanizePercentage }} of its storage quota. At the quota it can refuse uploads, which fails helm-push and blocks every deployment. ${REMEDY}`,
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            `${QUOTA_RATIO} > 0.75`,
          ),
          for: "15m",
          labels: { severity: "warning" },
        },
        {
          alert: "ChartsStorageQuotaCritical",
          annotations: {
            summary: "Helm chart storage is above 90% of its quota",
            description: escapePrometheusTemplate(
              `Charts has used {{ $value | humanizePercentage }} of its storage quota and is close to refusing uploads, which would block every deployment. ${REMEDY}`,
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            `${QUOTA_RATIO} > 0.9`,
          ),
          for: "5m",
          labels: { severity: "critical" },
        },
        {
          alert: "ChartsQuotaFlagUnreadable",
          annotations: {
            summary: "Charts cannot read its quota enforcement flag",
            description: `Charts has not reported a successful read of its quota enforcement flag for 30 minutes. Until it can, it stores every upload past the quota, even when enforcement is on. ${FLAG_REMEDY}`,
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(FLAG_UNREADABLE),
          for: "30m",
          labels: { severity: "warning" },
        },
        {
          alert: "ChartsOverQuotaUploadUnchecked",
          annotations: {
            summary: "Charts stored an upload past its quota without its flag",
            description: `In the last hour Charts stored an upload that exceeds its storage quota, because it could not read whether to refuse it. ${FLAG_REMEDY} ${REMEDY}`,
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            ACCEPTED_UNCHECKED,
          ),
          for: "0m",
          labels: { severity: "warning" },
        },
      ],
    },
  ];
}
