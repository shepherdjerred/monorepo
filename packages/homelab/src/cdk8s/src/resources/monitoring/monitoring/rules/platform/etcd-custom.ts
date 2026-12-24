import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

/** Two missed six-hourly runs, plus an hour. */
const ETCD_SNAPSHOT_STALE_SECONDS = 13 * 60 * 60;

// The gauge lives in worker memory, so a rollout drops it until the next run.
// The lookback outlasts the threshold: a rollout neither fires nor clears this.
const ETCD_SNAPSHOT_LAST_SUCCESS =
  "etcd_snapshot_last_success_timestamp_seconds[2d]";

export const ETCD_SNAPSHOT_STALE_EXPR = `(time() - max(max_over_time(${ETCD_SNAPSHOT_LAST_SUCCESS})) > ${String(ETCD_SNAPSHOT_STALE_SECONDS)}) or absent_over_time(${ETCD_SNAPSHOT_LAST_SUCCESS})`;

export function getEtcdCustomRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "etcd-custom",
      rules: [
        {
          alert: "EtcdHighFragmentation",
          annotations: {
            summary: "etcd database is highly fragmented",
            description: escapePrometheusTemplate(
              "etcd on {{ $labels.instance }} is actively using only {{ $value | humanizePercentage }} of its allocated database file, wasting disk and memory and risking space-quota exhaustion. Verify etcd cluster health and defragment the affected member with talosctl etcd defrag.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            "etcd_mvcc_db_total_size_in_use_in_bytes / etcd_mvcc_db_total_size_in_bytes < 0.2",
          ),
          for: "1h",
          labels: {
            severity: "warning",
          },
        },
        {
          alert: "EtcdSnapshotStale",
          annotations: {
            summary: "No recent offsite etcd snapshot",
            description:
              "The six-hourly etcd-snapshot Schedule has stored no verified etcd snapshot in Backblaze for over 13 hours. etcd has one member, so losing torvalds' system disk now loses cluster state since the last snapshot. Check the schedule and its last run in the Temporal UI, then the temporal-etcd-backup-worker logs. An expired Talos client certificate is one cause.",
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            ETCD_SNAPSHOT_STALE_EXPR,
          ),
          for: "30m",
          labels: {
            severity: "warning",
          },
        },
      ],
    },
  ];
}
