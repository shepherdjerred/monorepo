import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { CI_NODE_HOSTNAME } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import {
  CI_RAM_POOL,
  CI_RAM_WORKSPACE_VOLUME_SIZE,
} from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import {
  CI_RAM_POOL_DIR,
  ciRamPoolMemoryGib,
} from "@shepherdjerred/homelab/cdk8s/src/resources/ci-ram-pool.ts";
import { WOODPECKER_CI_NAMESPACE } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/ci/woodpecker-credentials.ts";
import { CI_WORKSPACE_ROUTE_CONFIG_MAP } from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/workspace-route.ts";
import { WOODPECKER_WORKSPACE_GOLDEN_RAM_CLAIM } from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/caches.ts";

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
 * Claims the RAM workspace routing policy decided
 * (`resources/woodpecker/workspace-route.ts`), counted once each over the last
 * 6h by the route state they were decided in. The labels reach Prometheus
 * through kube-state-metrics' claim label allowlist
 * (`argo-applications/observability/grafana-values.ts`).
 */
export const CI_RAM_ROUTE_CLAIMS_6H = "ci_workspace:ram_route_claims:count6h";
/** Each route state's share of the claims routed in the last 6h. */
export const CI_RAM_ROUTE_SHARE_6H = "ci_workspace:ram_route_share:ratio6h";
/**
 * Routing to NVMe because the pool is `full` is routine. Modelled on the
 * spike's measured mix (two verify slots busy, golden 6.06 GiB, zstd-1 at
 * ashift 12 unique data per verify 1.1 / 2.3 / 8.0 GB for base / Rust /
 * full-graph runs), about 15% of claims find the pool full; 12% to 36% across
 * its sensitivity range, the top with twice today's full-graph share and
 * 25-minute full-graph runs. A sustained share above 36% means the pool is
 * undersized for the real mix.
 */
export const CI_RAM_POOL_UNDERSIZED_FULL_SHARE = 0.36;
/** Below this many routed claims in 6h, a share is too noisy to act on. */
export const CI_RAM_ROUTE_MIN_CLAIMS_6H = 20;
/**
 * States that mean the pool cannot take work at all, not merely that it is
 * busy: the pool is missing or unhealthy, or nothing published a route.
 */
const UNAVAILABLE_STATES = "absent|unpublished";
/**
 * The RAM golden seed for the live pool generation is in flight. The pool is
 * new after every boot, and Temporal recreates the RAM golden claim on it
 * before seeding, so a claim created since liskov last booted belongs to this
 * generation. A seed that then stalls or fails pages through the CI
 * maintenance coordinator's own stream alerts.
 */
export const CI_RAM_GOLDEN_SEED_IN_FLIGHT_EXPR = `max(kube_persistentvolumeclaim_created{namespace="${WOODPECKER_CI_NAMESPACE}",persistentvolumeclaim="${WOODPECKER_WORKSPACE_GOLDEN_RAM_CLAIM}"}) > on() max(node_boot_time_seconds{node="${CI_NODE_HOSTNAME}"})`;
const degradedClaims = (states: string) =>
  `count(kube_persistentvolumeclaim_labels{namespace="${WOODPECKER_CI_NAMESPACE}",label_ci_sjer_red_workspace_route="nvme-degraded",label_ci_sjer_red_workspace_route_state=~"${states}"}) > 0`;

const routedClaims = `kube_persistentvolumeclaim_labels{namespace="woodpecker-ci",label_ci_sjer_red_workspace_route_state!=""}`;
export const CI_RAM_ROUTE_CLAIMS_6H_EXPR = `count by (state) (label_replace(max by (persistentvolumeclaim, label_ci_sjer_red_workspace_route_state) (max_over_time(${routedClaims}[6h])), "state", "$1", "label_ci_sjer_red_workspace_route_state", "(.+)"))`;
export const CI_RAM_ROUTE_SHARE_6H_EXPR = `${CI_RAM_ROUTE_CLAIMS_6H} / ignoring(state) group_left() sum(${CI_RAM_ROUTE_CLAIMS_6H})`;
/**
 * Claims sent to NVMe because the pool is down or no route was published, or
 * because it has no golden workspace while no seed for this pool generation is
 * in flight. After every reboot the pool spends its first several ticks
 * `seeding`, which is not an outage while the seed runs.
 */
export const CI_RAM_WORKSPACE_UNAVAILABLE_EXPR = `(${degradedClaims(UNAVAILABLE_STATES)}) or ((${degradedClaims("seeding")}) unless on() (${CI_RAM_GOLDEN_SEED_IN_FLIGHT_EXPR}))`;
/**
 * The route publisher stamps `publishedAt` on every publish, every 15
 * seconds, so the route ConfigMap's resourceVersion changes even on an idle
 * pool. Five minutes without a change means nothing is publishing, and the
 * routing policy keeps applying the last route it saw, however stale.
 */
export const CI_RAM_ROUTE_STALE_EXPR = `changes(kube_configmap_metadata_resource_version{namespace="${WOODPECKER_CI_NAMESPACE}",configmap="${CI_WORKSPACE_ROUTE_CONFIG_MAP}"}[5m]) == 0`;
/**
 * A RAM workspace, or the RAM golden claim, has used this share of its quota,
 * the claim size. The worst measured full-graph verify uses about 87% of it
 * (11.2 GB of 12Gi), and the golden's quota also counts its retained
 * snapshots, so crossing it says the repository is outgrowing the RAM quota
 * before full-graph verifies start failing with ENOSPC on it.
 */
export const CI_RAM_WORKSPACE_QUOTA_SHARE = 0.85;
const ramWorkspaceQuotaBytes = (() => {
  const match = /^(\d+)Gi$/u.exec(CI_RAM_WORKSPACE_VOLUME_SIZE);
  if (match?.[1] === undefined)
    throw new Error(
      `The RAM workspace size must be whole Gi: ${CI_RAM_WORKSPACE_VOLUME_SIZE}`,
    );
  return Number(match[1]) * 1024 ** 3;
})();
/** The largest dataset on the RAM pool, never the pool's root, against its quota. */
export const CI_RAM_WORKSPACE_NEAR_QUOTA_EXPR = `max by (node) (zfs_dataset_used_bytes{node="${CI_NODE_HOSTNAME}",dataset_name=~"${CI_RAM_POOL}/.+"}) > ${String(Math.round(ramWorkspaceQuotaBytes * CI_RAM_WORKSPACE_QUOTA_SHARE))}`;
export const CI_RAM_POOL_UNDERSIZED_EXPR = `${CI_RAM_ROUTE_SHARE_6H}{state="full"} > ${String(CI_RAM_POOL_UNDERSIZED_FULL_SHARE)} and on() sum(${CI_RAM_ROUTE_CLAIMS_6H}) >= ${String(CI_RAM_ROUTE_MIN_CLAIMS_6H)}`;

export function getCiRamPoolRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "ci-ram-pool-routing",
      interval: "1m",
      rules: [
        {
          record: CI_RAM_ROUTE_CLAIMS_6H,
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            CI_RAM_ROUTE_CLAIMS_6H_EXPR,
          ),
        },
        {
          record: CI_RAM_ROUTE_SHARE_6H,
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            CI_RAM_ROUTE_SHARE_6H_EXPR,
          ),
        },
      ],
    },
    {
      name: "ci-ram-pool",
      rules: [
        {
          alert: "CIRamWorkspaceUnavailable",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            CI_RAM_WORKSPACE_UNAVAILABLE_EXPR,
          ),
          for: "15m",
          labels: { severity: "warning", category: "ci" },
          annotations: {
            summary: "liskov's RAM workspace pool is not taking work",
            description:
              "For 15 minutes, workspace claims meant for the RAM pool have gone to NVMe because the pool is absent or unhealthy, no route was published, or the pool has no golden workspace and no seed for it has started since liskov booted (label ci.sjer.red/workspace-route-state; the RAM golden claim woodpecker-workspace-golden-ram is recreated when a seed starts). Their writes wear the pool drive until it recovers. The woodpecker-ci ConfigMap ci-workspace-route and each claim's ci.sjer.red/workspace-route-reason annotation say why; CIRamPoolUnavailable and the Temporal CI maintenance coordinator's RAM golden kind show the pool and the reseed. Turning woodpecker-ram-workspace-enabled off routes this work back to the ordinary pools.",
          },
        },
        {
          alert: "CIRamRouteStale",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            CI_RAM_ROUTE_STALE_EXPR,
          ),
          for: "10m",
          labels: { severity: "warning", category: "ci" },
          annotations: {
            summary: "Nothing is publishing the RAM workspace route",
            description:
              "The woodpecker-ci ConfigMap ci-workspace-route has not changed for 15 minutes, though the ci-ram-pool-route container rewrites it every 15 seconds. New RAM workspace claims are still routed by the last route it published, which may say the pool is ready when it is not. Check the ci-ram-pool DaemonSet in node-tuning (the ci-ram-pool-route container's logs and restarts) and its access to the API; turning woodpecker-ram-workspace-enabled off routes this work back to the ordinary pools.",
          },
        },
        {
          alert: "CIRamPoolUndersized",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            CI_RAM_POOL_UNDERSIZED_EXPR,
          ),
          for: "30m",
          // Recorded in the Alerts ledger without email: a capacity trend.
          labels: { severity: "warning", category: "ci-capacity" },
          annotations: {
            summary: "The RAM workspace pool is too small for the CI mix",
            description: `Over the last 6h, more than ${String(CI_RAM_POOL_UNDERSIZED_FULL_SHARE * 100)}% of RAM workspace claims went to NVMe because the pool was full; about 15% is expected at the measured mix. Either large runs have become more common or more lanes share the pool. Review ci_workspace:ram_route_share:ratio6h beside the CI pool writer budgets, then the pool's size (resources/ci-ram-pool.ts) against its compute-quota carve (ci-admission-budget.json ramPool).`,
          },
        },
        {
          alert: "CIRamWorkspaceNearQuota",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            CI_RAM_WORKSPACE_NEAR_QUOTA_EXPR,
          ),
          for: "2m",
          // Recorded in the Alerts ledger without email: a growth trend.
          labels: { severity: "warning", category: "ci-capacity" },
          annotations: {
            summary: "A RAM workspace is near its quota",
            description: `A dataset on the RAM workspace pool has used more than ${String(CI_RAM_WORKSPACE_QUOTA_SHARE * 100)}% of its ${CI_RAM_WORKSPACE_VOLUME_SIZE} quota. RAM workspaces are capped at the claim size (NVMe workspaces have 32Gi), so a workflow that keeps growing will fail with ENOSPC on the RAM pool first; the RAM golden claim's quota also counts its retained snapshots. Check zfs_dataset_used_bytes for zfspv-pool-ram datasets: a verify near the cap means the RAM workspace size (CI_RAM_WORKSPACE_VOLUME_SIZE in misc/storage/storage-classes.ts) and the pool's sizing in resources/ci-ram-pool.ts need revisiting together; a golden near it means its snapshots are pinned by long-lived clones.`,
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
          // Recorded in the Alerts ledger without email: a capacity trend.
          labels: { severity: "warning", category: "ci-capacity" },
          annotations: {
            summary:
              "liskov's RAM workspace pool holds more memory than it reserves",
            description: `For 15 minutes the RAM workspace pool's tmpfs on liskov has held more resident memory than its ${String(ciRamPoolMemoryGib())} GiB reservation (ramPool in ci-admission-budget.json), so liskov carries pages no pod request accounts for, and kubelet evicts CI pods, never the pool, if that eats the eviction margin. The reservation is the measured p90 occupancy; brief excursions are expected. Compare residentBytes with allocBytes in the ${CI_WORKSPACE_ROUTE_CONFIG_MAP} ConfigMap: the gap is freed space autotrim has not returned. Temporal's CI maintenance coordinator runs \`zpool trim\` once that gap grows 2 GiB past the residual its last trim left (ramTrim and ramTrimObservation in its ciMaintenance memo); a residual after a trim is expected, since extents under 32 KiB stay until ZFS reuses them. A small gap means the CI mix outgrew the reservation. Read the sizing notes in resources/ci-ram-pool.ts before raising ramPool (which comes out of the CI compute quota).`,
          },
        },
      ],
    },
  ];
}
