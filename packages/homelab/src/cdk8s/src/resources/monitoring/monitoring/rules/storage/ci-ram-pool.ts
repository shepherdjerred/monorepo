import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { CI_NODE_HOSTNAME } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { CI_RAM_POOL } from "@shepherdjerred/homelab/cdk8s/src/resources/ci-ram-pool.ts";

/**
 * Below this much free space a workspace on the RAM pool can no longer count
 * on finishing: ZFS answers the next large write with ENOSPC.
 */
export const CI_RAM_POOL_LOW_FREE_BYTES = 2 * 1024 ** 3;

const online = `node_zfs_zpool_state{node="${CI_NODE_HOSTNAME}",zpool="${CI_RAM_POOL}",state="online"}`;

/** The RAM pool must be imported and ONLINE; after a reboot its DaemonSet re-creates it within a minute. */
export const CI_RAM_POOL_UNAVAILABLE_EXPR = `(max by (node, zpool) (${online}) != 1) or absent(${online})`;
export const CI_RAM_POOL_SPACE_LOW_EXPR = `max by (node, dataset_name) (zfs_dataset_available_bytes{node="${CI_NODE_HOSTNAME}",dataset_name="${CI_RAM_POOL}"}) < ${String(CI_RAM_POOL_LOW_FREE_BYTES)}`;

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
      ],
    },
  ];
}
