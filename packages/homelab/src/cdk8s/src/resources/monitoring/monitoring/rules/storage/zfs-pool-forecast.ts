import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { CI_RAM_POOL } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

// Aggregated so a replaced node-exporter pod does not restart the trend.
const FREE = `max by (node, zpool_name) (zfs_zpool_free_bytes{zpool_name!="${CI_RAM_POOL}"})`;
const FREE_7D = `(${FREE})[7d:1h]`;
const TREND = `deriv(${FREE_7D})`;

/**
 * Days until a durable pool runs out of space at its 7-day trend. Volume
 * quotas cannot show this: together they exceed the pool. It needs three days
 * of history, because a shorter trend is mostly noise.
 */
export const ZFS_POOL_DAYS_LEFT_EXPR = `${FREE} / (${TREND} * -86400) < 30 and ${TREND} < 0 and count_over_time(${FREE_7D}) >= 72`;

export function zfsPoolForecastRule(): NonNullable<
  PrometheusRuleSpecGroups["rules"]
>[number] {
  return {
    alert: "ZfsPoolProjectedFull",
    annotations: {
      summary: escapePrometheusTemplate(
        "ZFS pool {{ $labels.zpool_name }} on {{ $labels.node }} will fill within 30 days",
      ),
      description: escapePrometheusTemplate(
        'At its 7-day trend, ZFS pool {{ $labels.zpool_name }} on {{ $labels.node }} runs out of space in {{ $value | printf "%.0f" }} days. A full pool fails writes for every volume on it, whatever their own quotas allow. Find the fastest-growing datasets and reclaim or move data before the pool reaches 80%.',
      ),
    },
    expr: PrometheusRuleSpecGroupsRulesExpr.fromString(ZFS_POOL_DAYS_LEFT_EXPR),
    for: "6h",
    labels: { severity: "warning", category: "storage" },
  };
}
