import { WOODPECKER_CI_NAMESPACE } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/ci/woodpecker-credentials.ts";
import {
  WOODPECKER_TOOL_CACHE_CLAIM,
  WOODPECKER_UV_CACHE_CLAIM,
} from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/caches.ts";
import { recordedPrometheusForecast } from "./prometheus-storage-forecast.ts";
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

const PVC_AVAILABLE =
  "max by (namespace, persistentvolumeclaim) (kubelet_volume_stats_available_bytes)";

/** A claim must also be on course to fill within this many horizons over two days. */
const RECENT_HORIZONS = 3;

/**
 * ZFS snapshots count against a claim's quota, so the filesystem reports a
 * shrinking capacity while used bytes stay flat. Fill rate is therefore the
 * faster of falling free space and growing used bytes.
 */
function pvcFillRate(range: string): string {
  const usedGrowth = `max by (namespace, persistentvolumeclaim) (deriv(kubelet_volume_stats_used_bytes${range}))`;
  const freeDecline = `max by (namespace, persistentvolumeclaim) (-deriv(kubelet_volume_stats_available_bytes${range}))`;
  return `((${usedGrowth} > ${freeDecline}) or ${freeDecline})`;
}

/** Claims on course to fill within {@link RECENT_HORIZONS} horizons at this rate. */
function pvcFillsSoon(range: string, seconds: number): string {
  return `(${pvcFillRate(range)} * ${String(RECENT_HORIZONS * seconds)} > ${PVC_AVAILABLE})`;
}

/**
 * The 7-day rate, or the 2-day rate for a claim enlarged in the past week: the
 * jump in free space would otherwise hide snapshot growth until it is a week
 * old. The enlargement must itself be over two days old, so the 2-day rate
 * leaves out growth from before it. Each day must also show the fill, which
 * rules out one short write; a write lasting into both days still counts.
 */
function pvcTrend(seconds: number): string {
  const requested =
    "kube_persistentvolumeclaim_resource_requests_storage_bytes";
  const by = "max by (namespace, persistentvolumeclaim)";
  const lowest = "min by (namespace, persistentvolumeclaim)";
  const on = "on (namespace, persistentvolumeclaim)";
  return `((${pvcFillRate("[2d]")}
and ${on} (${by} (${requested}) > ${lowest} (min_over_time(${requested}[7d])))
and ${on} (${by} (${requested}) <= ${lowest} (min_over_time(${requested}[2d])))
and ${on} ${pvcFillsSoon("[1d]", seconds)}
and ${on} ${pvcFillsSoon("[1d] offset 1d", seconds)})
or ${pvcFillRate("[7d]")})`;
}

/**
 * A single large write tilts the 7-day trend for days, so the last two days
 * must also point at a fill. Utilization is measured against the request. The
 * history guard spans 12 hours, so a gap in metrics a week ago does not silence
 * the forecast.
 */
export function pvcProjectedFullExpression(days: number): string {
  const seconds = days * 24 * 60 * 60;
  const requested =
    "max by (namespace, persistentvolumeclaim) (kube_persistentvolumeclaim_resource_requests_storage_bytes)";
  const capacity =
    "max by (namespace, persistentvolumeclaim) (kubelet_volume_stats_capacity_bytes)";
  const growth = pvcTrend(seconds);
  const utilizationFloor =
    days > 14
      ? `\nand on (namespace, persistentvolumeclaim)\n((1 - ${PVC_AVAILABLE} / ${requested}) >= 0.5)`
      : "";
  return `(
  ${PVC_AVAILABLE}
  /
  ${growth}
) < ${String(seconds)}
and on (namespace, persistentvolumeclaim)
${growth} > 0
and on (namespace, persistentvolumeclaim)
${pvcFillsSoon("[2d]", seconds)}
and on (namespace, persistentvolumeclaim) max by (namespace, persistentvolumeclaim) (last_over_time(kubelet_volume_stats_used_bytes[12h] offset 7d))${utilizationFloor}
unless on(namespace,persistentvolumeclaim)
(${recordedPrometheusForecast(days)} <= on(namespace,persistentvolumeclaim) ${capacity})
unless on(namespace,persistentvolumeclaim)
(${zfsPoolBoundPvcExpression})
unless on(namespace,persistentvolumeclaim)
(${periodicallyPrunedClaimSelector()})`;
}
