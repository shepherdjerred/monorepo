import { WOODPECKER_CI_NAMESPACE } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/ci/woodpecker-credentials.ts";
import {
  WOODPECKER_TOOL_CACHE_CLAIM,
  WOODPECKER_UV_CACHE_CLAIM,
} from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/caches.ts";
import { zfsPoolBoundPvcExpression } from "./resource-monitoring-zfs.ts";

export const memoryLeakExpression = [
  "((node_memory_MemTotal_bytes - node_memory_MemAvailable_bytes) - on(instance) ",
  "group_left node_zfs_arc_size) - ((node_memory_MemTotal_bytes offset 24h - ",
  "node_memory_MemAvailable_bytes offset 24h) - on(instance) group_left ",
  "node_zfs_arc_size offset 24h) > 8589934592",
].join("");

/**
 * Claims bounded by a scheduled prune or built-in daemon GC cap. While warming
 * or between prunes the claim grows monotonically, so a seven-day `deriv` sees
 * the rising edge and projects a fill that the configured prune/GC prevents.
 * Each entry names the schedule or policy that bounds it; a claim belongs here
 * only while that bound exists. Absolute usage still alerts through
 * PVCStorageHigh and ZfsPVCStorageHigh.
 */
export const PERIODICALLY_PRUNED_PVCS = [
  {
    namespace: WOODPECKER_CI_NAMESPACE,
    claim: WOODPECKER_UV_CACHE_CLAIM,
    // packages/temporal/src/schedules/schedule-definitions.ts
    prunedBy: "ci-uv-cache-prune-weekly",
  },
  {
    namespace: WOODPECKER_CI_NAMESPACE,
    claim: WOODPECKER_TOOL_CACHE_CLAIM,
    // packages/temporal/src/schedules/schedule-definitions.ts
    prunedBy: "ci-uv-cache-prune-weekly",
  },
  {
    namespace: "ci-cache",
    claim: "ci-cache-liskov",
    // packages/ci-cache/src/eviction.rs + packages/temporal/src/schedules/schedule-definitions-early.ts
    prunedBy: "ci-cache-evictor-and-turbo-cache-clean-daily",
  },
  {
    namespace: "buildkitd",
    claim: "buildkitd-cache-liskov",
    // packages/homelab/src/cdk8s/src/resources/buildkitd.ts ([[worker.oci.gcpolicy]] caps at 480 GiB / 600 GiB)
    prunedBy: "buildkitd-oci-gcpolicy",
  },
] as const;

function periodicallyPrunedClaimSelector(): string {
  return PERIODICALLY_PRUNED_PVCS.map(
    ({ namespace, claim }) =>
      `kubelet_volume_stats_used_bytes{namespace="${namespace}",persistentvolumeclaim="${claim}"}`,
  ).join(" or ");
}

/** A claim must also be on course to fill within this many horizons over two days. */
const RECENT_HORIZONS = 3;

/**
 * ZFS snapshots count against a claim's quota, so the filesystem reports a
 * shrinking capacity while used bytes stay flat. Fill rate is therefore the
 * faster of falling free space and growing used bytes. The second still works
 * in the week after a resize, though it cannot see snapshots.
 */
function pvcFillRate(window: string): string {
  const usedGrowth = `max by (namespace, persistentvolumeclaim) (deriv(kubelet_volume_stats_used_bytes[${window}]))`;
  const freeDecline = `max by (namespace, persistentvolumeclaim) (-deriv(kubelet_volume_stats_available_bytes[${window}]))`;
  return `((${usedGrowth} > ${freeDecline}) or ${freeDecline})`;
}

/**
 * A single large write tilts the 7-day trend for days, so the last two days
 * must also point at a fill. Utilization is measured against the request. The
 * history guard spans 12 hours, so a gap in metrics a week ago does not silence
 * the forecast.
 */
export function pvcProjectedFullExpression(days: number): string {
  const seconds = days * 24 * 60 * 60;
  const available =
    "max by (namespace, persistentvolumeclaim) (kubelet_volume_stats_available_bytes)";
  const requested =
    "max by (namespace, persistentvolumeclaim) (kube_persistentvolumeclaim_resource_requests_storage_bytes)";
  const capacity =
    "max by (namespace, persistentvolumeclaim) (kubelet_volume_stats_capacity_bytes)";
  const growth = pvcFillRate("7d");
  const utilizationFloor =
    days > 14
      ? `\nand on (namespace, persistentvolumeclaim)\n((1 - ${available} / ${requested}) >= 0.5)`
      : "";
  return `(
  ${available}
  /
  ${growth}
) < ${String(seconds)}
and on (namespace, persistentvolumeclaim)
${growth} > 0
and on (namespace, persistentvolumeclaim)
(${pvcFillRate("2d")} * ${String(RECENT_HORIZONS * seconds)} > ${available})
and on (namespace, persistentvolumeclaim) max by (namespace, persistentvolumeclaim) (last_over_time(kubelet_volume_stats_used_bytes[12h] offset 7d))${utilizationFloor}
unless on(namespace,persistentvolumeclaim)
(homelab:prometheus_pvc_forecast_bytes:${String(days)}d <= on(namespace,persistentvolumeclaim) ${capacity})
unless on(namespace,persistentvolumeclaim)
(${zfsPoolBoundPvcExpression})
unless on(namespace,persistentvolumeclaim)
(${periodicallyPrunedClaimSelector()})`;
}
