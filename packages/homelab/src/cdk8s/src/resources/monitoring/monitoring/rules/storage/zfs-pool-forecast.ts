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

// What volumes can still use. The pool's own free space also counts the part
// ZFS reserves, which was a full day of growth on the NVMe pool in 2026-12.
const USABLE = `max by (node, dataset_name) (zfs_dataset_available_bytes{dataset_name=~"zfspv-pool-[^/]+",dataset_name!="${CI_RAM_POOL}"})`;
const USABLE_2D = `(${USABLE})[2d:1h]`;

/**
 * Days until a durable pool has no usable space at its 2-day trend. When growth
 * speeds up, the 7-day trend still averages in the quieter days and warns more
 * than a day later. A 1-day trend mistakes one large write for growth.
 */
const ZFS_POOL_CRITICAL_EXPR = `${USABLE} / (deriv(${USABLE_2D}) * -86400) < 7 and deriv(${USABLE_2D}) < 0 and count_over_time(${USABLE_2D}) >= 36`;

type Rule = NonNullable<PrometheusRuleSpecGroups["rules"]>[number];

/** 12 hours outlasts a 6-hourly backup, whose snapshots move free space. */
export function zfsPoolCriticalForecastRule(): Rule {
  return {
    alert: "ZfsPoolProjectedFullWithin7Days",
    annotations: {
      summary: escapePrometheusTemplate(
        "ZFS pool {{ $labels.dataset_name }} on {{ $labels.node }} will fill within 7 days",
      ),
      description: escapePrometheusTemplate(
        'At its 2-day trend, ZFS pool {{ $labels.dataset_name }} on {{ $labels.node }} has no usable space left in {{ $value | printf "%.1f" }} days. A full pool fails writes for every volume on it, whatever their own quotas allow. Find what grew in the last two days and stop it or reclaim space now.',
      ),
    },
    expr: PrometheusRuleSpecGroupsRulesExpr.fromString(ZFS_POOL_CRITICAL_EXPR),
    for: "12h",
    labels: { severity: "critical", category: "storage" },
  };
}

export function zfsPoolForecastRule(): Rule {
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
