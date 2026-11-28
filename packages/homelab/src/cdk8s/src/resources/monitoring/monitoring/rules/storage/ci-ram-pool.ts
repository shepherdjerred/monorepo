import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { CI_NODE_HOSTNAME } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import {
  CI_RAM_POOL,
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
/**
 * The pool holds more than the memory its pod reserves (`ramPool`), so liskov
 * is carrying pages that no request accounts for. It watches the pool's own
 * used bytes, not the node's Shmem: the RAM-scratch emptyDirs of verify and
 * browser pods are Shmem too and would make a Shmem rule fire on ordinary CI.
 */
export const CI_RAM_POOL_OVER_RESERVATION_EXPR = `max by (node, dataset_name) (zfs_dataset_used_bytes{node="${CI_NODE_HOSTNAME}",dataset_name="${CI_RAM_POOL}"}) > ${String(ciRamPoolMemoryGib() * 1024 ** 3)}`;

export function getCiRamPoolRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "ci-ram-pool",
      rules: [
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
            description: `For 15 minutes the RAM workspace pool on liskov has held more than its ${String(ciRamPoolMemoryGib())} GiB memory reservation (ramPool in ci-admission-budget.json), so liskov carries pages no pod request accounts for. The reservation is the measured p90 occupancy; brief excursions are expected, a sustained one means the CI mix outgrew it. Compare the pool's used bytes with the reservation and the sizing notes in resources/ci-ram-pool.ts before raising ramPool (which comes out of the CI compute quota).`,
          },
        },
      ],
    },
  ];
}
