import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

/**
 * Dataset quota usage joined to the claim that owns the dataset.
 *
 * `zfs_dataset_used_bytes` carries no namespace, only the dataset name, so
 * the claim is found by volumename. A volumename is not unique among claims:
 * a Velero restore into its own namespace recreates the claim with the live
 * PV's volumeName and leaves it Pending, so two claims name one volume. Only
 * the Bound claim owns the dataset, so the claim side is reduced to Bound
 * claims first; otherwise the join is many-to-many and the rule fails to
 * evaluate. The phase series is aggregated by claim so a second
 * kube-state-metrics instance during a rollout cannot duplicate it.
 */
const ZFS_PVC_OWNER = `max by (volumename, namespace, persistentvolumeclaim) (
  kube_persistentvolumeclaim_info{volumename!=""}
  * on (namespace, persistentvolumeclaim) group_left()
  max by (namespace, persistentvolumeclaim) (
    kube_persistentvolumeclaim_status_phase{phase="Bound"} == 1
  )
)`;

export const zfsPvcUsedBytesExpression = `label_replace(
  zfs_dataset_used_bytes{dataset_name=~".*/pvc-.*"},
  "volumename",
  "$1",
  "dataset_name",
  ".*/(pvc-.*)"
)
* on (volumename) group_left(namespace, persistentvolumeclaim)
${ZFS_PVC_OWNER}`;

export const zfsPvcUsageExpression = `label_replace(
  zfs_dataset_used_bytes{dataset_name=~".*/pvc-.*"}
  /
  (
    zfs_dataset_used_bytes{dataset_name=~".*/pvc-.*"}
    + zfs_dataset_available_bytes{dataset_name=~".*/pvc-.*"}
  ),
  "volumename",
  "$1",
  "dataset_name",
  ".*/(pvc-.*)"
)
* on (volumename) group_left(namespace, persistentvolumeclaim)
${ZFS_PVC_OWNER}`;

/**
 * Claims whose free space is their whole pool's, because the pool has less left
 * than the claim's quota. Expanding such a claim adds nothing. The pool's own
 * forecasts cover it: ZfsPoolProjectedFull (30 days, warning) and
 * ZfsPoolProjectedFullWithin7Days (critical), in storage/zfs-pool-forecast.ts.
 */
export const zfsPoolBoundPvcExpression = `label_replace(
  label_replace(
    zfs_dataset_available_bytes{dataset_name=~".*/pvc-.*"},
    "pool", "$1", "dataset_name", "(.*)/pvc-.*"
  )
  >= on (node, pool) group_left()
  0.99 * label_replace(
    max by (node, dataset_name) (zfs_dataset_available_bytes{dataset_name!~".*/.*"}),
    "pool", "$1", "dataset_name", "(.*)"
  ),
  "volumename", "$1", "dataset_name", ".*/(pvc-.*)"
)
* on (volumename) group_left(namespace, persistentvolumeclaim)
${ZFS_PVC_OWNER}`;

const BUILDKITD_CACHE_PVC_SELECTOR =
  'kube_persistentvolumeclaim_info{namespace="buildkitd",persistentvolumeclaim=~"buildkitd-cache.*"}';

function excludeBuildkitdCache(expression: string): string {
  return `(${expression}) unless on (namespace, persistentvolumeclaim) ${BUILDKITD_CACHE_PVC_SELECTOR}`;
}

export function getZfsPvcRuleGroup(): PrometheusRuleSpecGroups {
  return {
    name: "resource-zfs-pvc-monitoring",
    rules: [
      {
        alert: "ZfsPVCStorageHigh",
        annotations: {
          summary: "ZFS PVC quota usage is above 75%",
          description: escapePrometheusTemplate(
            "ZFS-backed PVC {{ $labels.namespace }}/{{ $labels.persistentvolumeclaim }} ({{ $labels.dataset_name }}) is using {{ $value | humanizePercentage }} of its dataset quota including snapshot-retained blocks. Prune stale VolumeSnapshots, clean up application data, or expand the PVC size in cdk8s before writes start failing.",
          ),
        },
        expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
          excludeBuildkitdCache(`(${zfsPvcUsageExpression}) > 0.75`),
        ),
        for: "15m",
        labels: { severity: "warning" },
      },
      {
        alert: "ZfsPVCStorageCritical",
        annotations: {
          summary: "ZFS PVC quota usage is critically high (above 90%)",
          description: escapePrometheusTemplate(
            "ZFS-backed PVC {{ $labels.namespace }}/{{ $labels.persistentvolumeclaim }} ({{ $labels.dataset_name }}) is using {{ $value | humanizePercentage }} of its dataset quota including snapshot-retained blocks, putting the workload at immediate risk of out-of-space write failures. Delete unneeded VolumeSnapshots or expand the PVC storage request immediately.",
          ),
        },
        expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
          excludeBuildkitdCache(`(${zfsPvcUsageExpression}) > 0.90`),
        ),
        for: "5m",
        labels: { severity: "critical" },
      },
    ],
  };
}
