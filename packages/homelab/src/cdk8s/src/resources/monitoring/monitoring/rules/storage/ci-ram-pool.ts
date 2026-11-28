import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { CI_NODE_HOSTNAME } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { CI_RAM_POOL } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import {
  CI_RAM_POOL_DIR,
  ciRamPoolMemoryGib,
} from "@shepherdjerred/homelab/cdk8s/src/resources/ci-ram-pool.ts";

/**
 * Below this much free space a workspace on the RAM pool can no longer count
 * on finishing: ZFS answers the next large write with ENOSPC.
 */
export const CI_RAM_POOL_LOW_FREE_BYTES = 2 * 1024 ** 3;

const online = `node_zfs_zpool_state{node="${CI_NODE_HOSTNAME}",zpool="${CI_RAM_POOL}",state="online"}`;

/** The RAM pool must be imported and ONLINE; after a reboot its DaemonSet re-creates it within a minute. */
export const CI_RAM_POOL_UNAVAILABLE_EXPR = `(max by (node, zpool) (${online}) != 1) or absent(${online})`;
export const CI_RAM_POOL_SPACE_LOW_EXPR = `max by (node, dataset_name) (zfs_dataset_available_bytes{node="${CI_NODE_HOSTNAME}",dataset_name="${CI_RAM_POOL}"}) < ${String(CI_RAM_POOL_LOW_FREE_BYTES)}`;
const tmpfs = (metric: string) =>
  `${metric}{node="${CI_NODE_HOSTNAME}",mountpoint="${CI_RAM_POOL_DIR}",fstype="tmpfs"}`;
/**
 * Memory the pool's tmpfs holds: the vdev's resident pages, which liskov
 * carries whatever ZFS reports. ZFS's own used bytes miss freed blocks autotrim
 * has not punched back out of the vdev yet: extents under
 * `zfs_trim_extent_bytes_min` (32 KiB), which interleaved small files leave,
 * and trims still batching over `zfs_trim_txg_batch` txgs. The tmpfs is
 * also isolated from the RAM-scratch emptyDirs of verify and browser pods,
 * which are Shmem too and would make a Shmem rule fire on ordinary CI.
 */
export const CI_RAM_POOL_RESIDENT_BYTES_EXPR = `max by (node, mountpoint) (${tmpfs("node_filesystem_size_bytes")} - ${tmpfs("node_filesystem_avail_bytes")})`;
/**
 * The pool's tmpfs holds more than the memory its pod reserves (`ramPool`), so
 * liskov is carrying pages that no request accounts for.
 */
export const CI_RAM_POOL_OVER_RESERVATION_EXPR = `${CI_RAM_POOL_RESIDENT_BYTES_EXPR} > ${String(ciRamPoolMemoryGib() * 1024 ** 3)}`;

/**
 * Workspace claims the routing policy sent to NVMe instead of the RAM pool
 * (`resources/woodpecker/workspace-route.ts`), by reason state. The label
 * reaches Prometheus through kube-state-metrics' claim label allowlist
 * (`argo-applications/observability/grafana-values.ts`).
 */
export const CI_RAM_WORKSPACE_DEGRADED_CLAIMS = `count(kube_persistentvolumeclaim_labels{namespace="woodpecker-ci",label_ci_sjer_red_workspace_route="nvme-degraded"})`;

export function getCiRamPoolRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "ci-ram-pool",
      rules: [
        {
          alert: "CIRamWorkspaceDegraded",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            `${CI_RAM_WORKSPACE_DEGRADED_CLAIMS} > 0`,
          ),
          for: "15m",
          labels: { severity: "warning", category: "ci" },
          annotations: {
            summary: "CI workspaces meant for the RAM pool are running on NVMe",
            description:
              "For 15 minutes, workspace claims routed to liskov's RAM pool have been created on the NVMe workspace class instead (label ci.sjer.red/workspace-route=nvme-degraded), so their writes wear the pool drive. Each claim's ci.sjer.red/workspace-route-reason annotation, and the woodpecker-ci ConfigMap ci-workspace-route, say why: the pool is absent, has no golden workspace yet, or is full. Turning woodpecker-ram-workspace-enabled off routes this work back to the ordinary pools.",
          },
        },
        {
          alert: "CIRamPoolUnavailable",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            CI_RAM_POOL_UNAVAILABLE_EXPR,
          ),
          for: "10m",
          labels: { severity: "warning", category: "ci" },
          annotations: {
            summary: "liskov's RAM workspace pool is not online",
            description:
              "The ZFS pool that keeps CI workspaces in memory on liskov is missing or not ONLINE, so its workspaces cannot be created there. The ci-ram-pool DaemonSet in node-tuning creates it at boot and never destroys an existing pool; read its logs and follow the RAM workspace pool runbook in packages/homelab/src/talos/liskov/README.md.",
          },
        },
        {
          alert: "CIRamPoolSpaceLow",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            CI_RAM_POOL_SPACE_LOW_EXPR,
          ),
          for: "5m",
          labels: { severity: "warning", category: "ci" },
          annotations: {
            summary: "liskov's RAM workspace pool is nearly full",
            description:
              "The RAM workspace pool on liskov has less than 2 GiB free, so CI workspaces on it are about to fail their writes with ENOSPC (No space left on device). Check which workspaces hold the space and whether the pool's size still covers its concurrent workflows.",
          },
        },
        {
          alert: "CIRamPoolOverReservation",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            CI_RAM_POOL_OVER_RESERVATION_EXPR,
          ),
          for: "15m",
          labels: { severity: "warning", category: "ci" },
          annotations: {
            summary:
              "liskov's RAM workspace pool holds more memory than it reserves",
            description: `For 15 minutes the RAM workspace pool's tmpfs on liskov has held more resident memory than its ${String(ciRamPoolMemoryGib())} GiB reservation (ramPool in ci-admission-budget.json), so liskov carries pages no pod request accounts for, and kubelet evicts CI pods, never the pool, if that eats the eviction margin. The reservation is the measured p90 occupancy; brief excursions are expected. Compare the tmpfs's used bytes with \`zpool list -Hp -o alloc ${CI_RAM_POOL}\`: a large gap is freed space autotrim has not returned, which \`zpool trim -w ${CI_RAM_POOL}\` gives back; a small one means the CI mix outgrew the reservation. Read the sizing notes in resources/ci-ram-pool.ts before raising ramPool (which comes out of the CI compute quota).`,
          },
        },
      ],
    },
  ];
}
