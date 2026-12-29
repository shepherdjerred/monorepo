import { describe, it } from "vitest";
import { WOODPECKER_UV_CACHE_CLAIM } from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/caches.ts";
import { WOODPECKER_CI_NAMESPACE } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/ci/woodpecker-credentials.ts";
import { pvcProjectedFullExpression } from "./resource-monitoring-expressions.ts";
import { expectPromtoolFixturePass } from "./promtool-fixture.ts";

const HOURS = 8 * 24;
const CAPACITY = 1_000_000_000_000;

type ClaimGrowthOptions = {
  namespace: string;
  claim: string;
  initialUsedBytes: number;
  growthPerHourBytes: number;
  extraLabels?: string;
};

function growingClaim({
  namespace,
  claim,
  initialUsedBytes,
  growthPerHourBytes,
  extraLabels = "",
}: ClaimGrowthOptions) {
  const extra = extraLabels === "" ? "" : `,${extraLabels}`;
  const key = `namespace="${namespace}",persistentvolumeclaim="${claim}"${extra}`;
  const initialAvailable = CAPACITY - initialUsedBytes;
  return [
    {
      series: `kubelet_volume_stats_used_bytes{${key}}`,
      values: `${String(initialUsedBytes)}+${String(growthPerHourBytes)}x${String(HOURS)}`,
    },
    {
      series: `kubelet_volume_stats_available_bytes{${key}}`,
      values: `${String(initialAvailable)}-${String(growthPerHourBytes)}x${String(HOURS)}`,
    },
    {
      series: `kubelet_volume_stats_capacity_bytes{${key}}`,
      values: `${String(CAPACITY)}+0x${String(HOURS)}`,
    },
    requestSeries(namespace, claim),
  ];
}

function requestSeries(
  namespace: string,
  claim: string,
  values = `${String(CAPACITY)}+0x${String(HOURS)}`,
) {
  return {
    series: `kube_persistentvolumeclaim_resource_requests_storage_bytes{namespace="${namespace}",persistentvolumeclaim="${claim}"}`,
    values,
  };
}

/** A claim whose free space need not mirror its used bytes, as with snapshots. */
function claimWithFree(
  claim: string,
  freeValues: string,
  usedValues = `100000000000+0x${String(HOURS)}`,
  requestedValues?: string,
) {
  const key = `namespace="media",persistentvolumeclaim="${claim}"`;
  return [
    {
      series: `kubelet_volume_stats_used_bytes{${key}}`,
      values: usedValues,
    },
    {
      series: `kubelet_volume_stats_available_bytes{${key}}`,
      values: freeValues,
    },
    requestSeries("media", claim, requestedValues),
  ];
}

/** The claim's ZFS dataset in the one pool, and the claim that owns it. */
function claimDataset(claim: string, freeValues: string) {
  const key = `namespace="media",persistentvolumeclaim="${claim}"`;
  return [
    {
      series: `zfs_dataset_available_bytes{node="torvalds",dataset_name="zfspv-pool-nvme/pvc-${claim}"}`,
      values: freeValues,
    },
    {
      series: `kube_persistentvolumeclaim_info{${key},volumename="pvc-${claim}"}`,
      values: `1+0x${String(HOURS)}`,
    },
    {
      series: `kube_persistentvolumeclaim_status_phase{${key},phase="Bound"}`,
      values: `1+0x${String(HOURS)}`,
    },
  ];
}

const POOL_FREE = `600000000000-1000000000x${String(HOURS)}`;
const SNAPSHOT_HEAVY_FREE = `900000000000-4000000000x${String(HOURS)}`;

describe("PVC fill projection", () => {
  it("gates 60d warnings on >=50% utilization while keeping 14d critical unconditional and deduplicating scrape series", async () => {
    await expectPromtoolFixturePass({
      evaluation_interval: "1h",
      tests: [
        {
          interval: "1h",
          input_series: [
            // <50% full (19.2% at 192h) with ~34d remaining: must NOT fire 60d warning or 14d critical.
            ...growingClaim({
              namespace: "media",
              claim: "bursty-under-half",
              initialUsedBytes: 0,
              growthPerHourBytes: 1_000_000_000,
            }),
            // >=50% full (59.2% at 192h) with ~17d remaining across two kubelet scrape targets:
            // deduplicates to a single series and fires 60d warning, not 14d critical.
            ...growingClaim({
              namespace: "media",
              claim: "library",
              initialUsedBytes: 400_000_000_000,
              growthPerHourBytes: 1_000_000_000,
              extraLabels: 'instance="kubelet-a"',
            }),
            ...growingClaim({
              namespace: "media",
              claim: "library",
              initialUsedBytes: 400_000_000_000,
              growthPerHourBytes: 1_000_000_000,
              extraLabels: 'instance="kubelet-b"',
            }),
            // <50% full (48.0% at 192h) with steep growth (~8.7d remaining):
            // suppressed on 60d warning (<50% floor), but DOES fire 14d critical unconditionally!
            ...growingClaim({
              namespace: "media",
              claim: "steep-under-half",
              initialUsedBytes: 0,
              growthPerHourBytes: 2_500_000_000,
            }),
            // Flat used bytes, but snapshots leave 132 GB free and falling: both fire.
            ...claimWithFree("snapshot-heavy", SNAPSHOT_HEAVY_FREE),
            ...claimDataset("snapshot-heavy", SNAPSHOT_HEAVY_FREE),
            // The same claim with snapshots at a steady state: neither fires.
            ...claimWithFree(
              "snapshot-steady",
              `132000000000+0x${String(HOURS)}`,
            ),
            // One large write four days ago tilts the 7-day trend: neither fires.
            ...claimWithFree(
              "one-off-step",
              "500000000000+0x95 200000000000+0x96",
              "100000000000+0x95 400000000000+0x96",
            ),
            // Grown by 300 GB two days ago, so free space rose over the week;
            // used bytes still show the fill: both fire.
            ...claimWithFree(
              "resized",
              "400000000000-2500000000x143 340000000000-2500000000x48",
              `100000000000+2500000000x${String(HOURS)}`,
            ),
            // Enlarged three days ago while snapshots keep eating free space: the
            // 7-day trend rises, the last two days show the fill, both fire.
            ...claimWithFree(
              "enlarged-snapshots",
              "400000000000-2000000000x119 460000000000-1500000000x72",
              undefined,
              "700000000000+0x119 1000000000000+0x72",
            ),
            // Enlarged five days ago, then one large write today: neither fires.
            ...claimWithFree(
              "enlarged-step",
              "650000000000+0x174 520000000000+0x17",
              undefined,
              "700000000000+0x71 1000000000000+0x120",
            ),
            // Enlarged five days ago, then one large write yesterday that has
            // since stopped: neither fires.
            ...claimWithFree(
              "enlarged-step-yesterday",
              "650000000000+0x155 520000000000+0x36",
              undefined,
              "700000000000+0x71 1000000000000+0x120",
            ),
            // A long fill that ended just after yesterday's enlargement: the
            // 2-day rate still holds the old growth, neither fires.
            ...claimWithFree(
              "enlarged-after-fill",
              "352000000000+0x139 352000000000-4000000000x27 640000000000-4000000000x10 600000000000+0x13",
              "300000000000+0x139 300000000000+4000000000x38 452000000000+0x13",
              "790000000000+0x167 1190000000000+0x24",
            ),
            // Metrics were missing exactly seven days ago: still fires 60d.
            ...claimWithFree(
              "history-gap",
              "600000000000-1000000000x20 _x6 573000000000-1000000000x165",
              "400000000000+1000000000x20 _x6 427000000000+1000000000x165",
            ),
            // Free space is the pool's, not the quota's: left to the pool alert.
            ...claimWithFree(
              "pool-bound",
              POOL_FREE,
              `400000000000+1000000000x${String(HOURS)}`,
            ),
            ...claimDataset("pool-bound", POOL_FREE),
            {
              series:
                'zfs_dataset_available_bytes{node="torvalds",dataset_name="zfspv-pool-nvme"}',
              values: POOL_FREE,
            },
            // Periodically pruned cache >=50% full: still skipped.
            ...growingClaim({
              namespace: WOODPECKER_CI_NAMESPACE,
              claim: WOODPECKER_UV_CACHE_CLAIM,
              initialUsedBytes: 400_000_000_000,
              growthPerHourBytes: 1_000_000_000,
            }),
            // BuildKit cache bounded by [[worker.oci.gcpolicy]] at 80% of PVC: skipped.
            ...growingClaim({
              namespace: "buildkitd",
              claim: "buildkitd-cache-liskov",
              initialUsedBytes: 400_000_000_000,
              growthPerHourBytes: 2_500_000_000,
            }),
            // Another >=50% claim in the same namespace is not exempt.
            ...growingClaim({
              namespace: WOODPECKER_CI_NAMESPACE,
              claim: "woodpecker-go-cache",
              initialUsedBytes: 400_000_000_000,
              growthPerHourBytes: 1_000_000_000,
            }),
          ],
          promql_expr_test: [
            {
              // Test rounded raw expression (no outer `count by`) so duplicate series would fail this assertion.
              expr: `round(${pvcProjectedFullExpression(60)})`,
              eval_time: `${String(HOURS)}h`,
              exp_samples: [
                {
                  labels:
                    '{namespace="media",persistentvolumeclaim="enlarged-snapshots"}',
                  value: 844_800,
                },
                {
                  labels:
                    '{namespace="media",persistentvolumeclaim="history-gap"}',
                  value: 1_468_800,
                },
                {
                  labels: '{namespace="media",persistentvolumeclaim="library"}',
                  value: 1_468_800,
                },
                {
                  labels: '{namespace="media",persistentvolumeclaim="resized"}',
                  value: 316_800,
                },
                {
                  labels:
                    '{namespace="media",persistentvolumeclaim="snapshot-heavy"}',
                  value: 118_800,
                },
                {
                  labels: `{namespace="${WOODPECKER_CI_NAMESPACE}",persistentvolumeclaim="woodpecker-go-cache"}`,
                  value: 1_468_800,
                },
              ],
            },
            {
              expr: `round(${pvcProjectedFullExpression(14)})`,
              eval_time: `${String(HOURS)}h`,
              exp_samples: [
                {
                  labels:
                    '{namespace="media",persistentvolumeclaim="enlarged-snapshots"}',
                  value: 844_800,
                },
                {
                  labels: '{namespace="media",persistentvolumeclaim="resized"}',
                  value: 316_800,
                },
                {
                  labels:
                    '{namespace="media",persistentvolumeclaim="snapshot-heavy"}',
                  value: 118_800,
                },
                {
                  labels:
                    '{namespace="media",persistentvolumeclaim="steep-under-half"}',
                  value: 748_800,
                },
              ],
            },
          ],
        },
      ],
    });
  });
});
