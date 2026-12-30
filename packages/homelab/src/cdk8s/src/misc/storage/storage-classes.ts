import type { Chart } from "cdk8s";
import { KubeStorageClass } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  VolumeSnapshotClass,
  VolumeSnapshotClassDeletionPolicy,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/snapshot.storage.k8s.io.ts";
import { CI_NODE_HOSTNAME } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";

// Note: K8s storage class names don't match hardware (legacy naming)
// - "zfs-ssd" is backed by NVMe SSDs
// - "zfs-hdd" is backed by SATA SSDs
//
// "zfs-ssd" provisions uncompressed datasets. It remains for claims that
// already use it (a PVC's class is immutable; see
// zfs-nvme-uncompressed-claims.ts) and for charts that name it directly.
export const NVME_STORAGE_CLASS = "zfs-ssd";
export const SATA_STORAGE_CLASS = "zfs-hdd";
// NVMe pool with lz4 compression ON, and the default for new ZfsNvmeVolume
// claims. A StorageClass's `parameters` are immutable, so compression is
// chosen per class at provision time and cannot be toggled on `zfs-ssd` in
// place. lz4 aborts early on incompressible data, so it costs little CPU and
// cuts the bytes written to the NVMe pool, whose write budget is the
// constraint. Existing `zfs-ssd` datasets move to lz4 through their ZFSVolume
// resources instead (packages/homelab/scripts/zfs-nvme-lz4.ts).
export const NVME_STORAGE_CLASS_LZ4 = "zfs-ssd-lz4";
// NVMe pool with lz4 compression and 16k recordsize tuned for PostgreSQL 8 KiB
// pages, avoiding 128k copy-on-write read-modify-write amplification on new
// database claims. Existing Postgres datasets move to 16k via their ZFSVolume
// CRs (packages/homelab/scripts/zfs-pg-recordsize.ts).
export const NVME_STORAGE_CLASS_PG = "zfs-ssd-pg";

/**
 * Per-workflow CI workspaces: Woodpecker creates one claim per workflow and
 * deletes it when the workflow ends.
 *
 * Its own class for two properties the cache class must not have:
 *
 * - `reclaimPolicy: Delete`. Under Retain, every deleted workspace would
 *   leave its dataset on the CI pool, and a pool that only grows is the
 *   disk-full failure the July 2026 freezes began with.
 * - Provisioning only on the CI node. The claim binds wherever its first pod
 *   lands (`WaitForFirstConsumer`), so this keeps a misplaced pod from
 *   putting a workspace on the production node's pool.
 */
export const CI_WORKSPACE_STORAGE_CLASS = "ci-workspace";
/**
 * Size of every non-gate Woodpecker workspace claim and of the golden claim
 * they are cloned from. A ZFS quota, not a reservation. It must be a whole
 * number of GiB: the ZFS driver rounds a volume up to whole GiB, the golden
 * snapshot's restore size is that rounded size, and the CSI provisioner
 * refuses a clone that requests less than its snapshot. A decimal size such as
 * 32G rounds up to 30Gi and no clone could be made from it.
 *
 * The golden claim uses `quotaType: quota`, which charges live data plus all
 * retained and deferred-destroy snapshots (pinned while workflow clones run)
 * against the same limit. At ~8 GiB per golden tree, 64Gi leaves headroom for
 * two retained snapshots, active deferred-destroy snapshots, live target, and
 * staging during refresh without hitting EDQUOT.
 */
export const CI_WORKSPACE_VOLUME_SIZE = "64Gi";
/**
 * Workspaces on liskov's RAM workspace pool (`resources/ci-ram-pool.ts`).
 * Like `ci-workspace`, the class deletes each volume with its claim and
 * provisions only on liskov. Volumes are thin: each clone's ZFS quota, the
 * claim size, bounds the data unique to it, and nothing is reserved.
 */
export const CI_RAM_WORKSPACE_STORAGE_CLASS = "ci-workspace-ram";
/**
 * The RAM pool's golden workspace claim. Its own class keeps it out of the
 * workspace routing policy, which handles every `ci-workspace-ram` claim.
 */
export const CI_RAM_GOLDEN_STORAGE_CLASS = "ci-golden-ram";
/**
 * Size of every RAM workspace claim and of the RAM golden claim they clone.
 * It is the per-clone quota: the measured worst full-graph verify leaves about
 * 11.2 GB of unique data on the pool (zstd-1 at ashift 12), so 12Gi holds it.
 */
export const CI_RAM_WORKSPACE_VOLUME_SIZE = "12Gi";
/**
 * liskov's RAM workspace pool, created by `resources/ci-ram-pool.ts`. The
 * `zfspv-pool-` prefix puts it under the weekly ZFS maintenance schedule,
 * which keeps its autotrim on but does not scrub it, and the scrub and
 * pool-capacity alerts skip it: its contents are disposable and gone at the
 * next reboot, and its own alerts watch its space.
 */
export const CI_RAM_POOL = "zfspv-pool-ram";
/**
 * Measured 2026-11-28 on a live verify workspace (2.36 GB of its new outputs
 * and a tenth of its node_modules): zstd-1 at ashift 12 allocates 0.606 of the
 * new outputs' bytes and 0.404 of node_modules, against 0.669 and 0.514 for
 * the NVMe pool's lz4. zstd-3 allocates 2 to 4% less for twice the CPU,
 * which liskov runs short of first.
 */
export const CI_RAM_POOL_COMPRESSION = "zstd-1";
export const MC_CAPTURE_STORAGE_CLASS = "mc-capture-fixture";

/**
 * Talos SELinux mount label for ZFS datasets. OpenEBS ZFS LocalPV mounts
 * legacy datasets with `seclabel` but leaves existing files `unlabeled_t`,
 * generating continuous `pod_t -> unlabeled_t` AVC denials and `audit_lost`
 * drops on both nodes. Setting a mount-level `ephemeral_t` context keeps
 * SELinux enabled while letting pods access their ZFS volumes cleanly.
 */
export const ZFS_SELINUX_MOUNT_OPTION =
  "context=system_u:object_r:ephemeral_t:s0";

export const ZFS_SELINUX_MOUNT_OPTIONS = [ZFS_SELINUX_MOUNT_OPTION];

export function createStorageClasses(chart: Chart) {
  new KubeStorageClass(chart, "mc-capture-fixture", {
    metadata: { name: MC_CAPTURE_STORAGE_CLASS },
    provisioner: "zfs.csi.openebs.io",
    allowVolumeExpansion: false,
    reclaimPolicy: "Delete",
    mountOptions: ZFS_SELINUX_MOUNT_OPTIONS,
    parameters: {
      fstype: "zfs",
      poolname: "zfspv-pool-nvme",
      compression: "lz4",
      dedup: "off",
      recordsize: "128k",
      shared: "yes",
    },
    volumeBindingMode: "WaitForFirstConsumer",
  });
  new KubeStorageClass(chart, "host-zfs-ssd", {
    metadata: { name: NVME_STORAGE_CLASS },
    provisioner: "zfs.csi.openebs.io",
    allowVolumeExpansion: true,
    reclaimPolicy: "Retain",
    mountOptions: ZFS_SELINUX_MOUNT_OPTIONS,
    parameters: {
      fstype: "zfs",
      // "csi.storage.k8s.io/fstype": "zfs",
      poolname: "zfspv-pool-nvme",
      compression: "off",
      dedup: "off",
      recordsize: "128k",
      shared: "yes",
    },
    volumeBindingMode: "WaitForFirstConsumer",
  });

  new KubeStorageClass(chart, "host-zfs-ssd-lz4", {
    metadata: { name: NVME_STORAGE_CLASS_LZ4 },
    provisioner: "zfs.csi.openebs.io",
    allowVolumeExpansion: true,
    reclaimPolicy: "Retain",
    mountOptions: ZFS_SELINUX_MOUNT_OPTIONS,
    parameters: {
      fstype: "zfs",
      poolname: "zfspv-pool-nvme",
      // The whole point of this class: lz4 compression on. See the
      // NVME_STORAGE_CLASS_LZ4 export comment.
      compression: "lz4",
      dedup: "off",
      recordsize: "128k",
      shared: "yes",
    },
    volumeBindingMode: "WaitForFirstConsumer",
  });

  new KubeStorageClass(chart, "host-zfs-ssd-pg", {
    metadata: { name: NVME_STORAGE_CLASS_PG },
    provisioner: "zfs.csi.openebs.io",
    allowVolumeExpansion: true,
    reclaimPolicy: "Retain",
    mountOptions: ZFS_SELINUX_MOUNT_OPTIONS,
    parameters: {
      fstype: "zfs",
      poolname: "zfspv-pool-nvme",
      compression: "lz4",
      dedup: "off",
      recordsize: "16k",
      shared: "yes",
    },
    volumeBindingMode: "WaitForFirstConsumer",
  });

  new KubeStorageClass(chart, "ci-workspace", {
    metadata: { name: CI_WORKSPACE_STORAGE_CLASS },
    provisioner: "zfs.csi.openebs.io",
    allowVolumeExpansion: false,
    reclaimPolicy: "Delete",
    mountOptions: ZFS_SELINUX_MOUNT_OPTIONS,
    parameters: {
      fstype: "zfs",
      poolname: "zfspv-pool-nvme",
      compression: "lz4",
      dedup: "off",
      recordsize: "128k",
      // A workflow's clone, service, and step pods mount the same claim.
      shared: "yes",
    },
    volumeBindingMode: "WaitForFirstConsumer",
    allowedTopologies: [
      {
        matchLabelExpressions: [
          { key: "kubernetes.io/hostname", values: [CI_NODE_HOSTNAME] },
        ],
      },
    ],
  });

  for (const [id, name] of [
    ["ci-workspace-ram", CI_RAM_WORKSPACE_STORAGE_CLASS],
    ["ci-golden-ram", CI_RAM_GOLDEN_STORAGE_CLASS],
  ] as const) {
    new KubeStorageClass(chart, id, {
      metadata: { name },
      provisioner: "zfs.csi.openebs.io",
      allowVolumeExpansion: false,
      reclaimPolicy: "Delete",
      mountOptions: ZFS_SELINUX_MOUNT_OPTIONS,
      parameters: {
        fstype: "zfs",
        poolname: CI_RAM_POOL,
        compression: CI_RAM_POOL_COMPRESSION,
        dedup: "off",
        recordsize: "128k",
        thinprovision: "yes",
        shared: "yes",
      },
      volumeBindingMode: "WaitForFirstConsumer",
      allowedTopologies: [
        {
          matchLabelExpressions: [
            { key: "kubernetes.io/hostname", values: [CI_NODE_HOSTNAME] },
          ],
        },
      ],
    });
  }

  new KubeStorageClass(chart, "host-zfs-hdd", {
    metadata: { name: SATA_STORAGE_CLASS },
    provisioner: "zfs.csi.openebs.io",
    allowVolumeExpansion: true,
    reclaimPolicy: "Retain",
    mountOptions: ZFS_SELINUX_MOUNT_OPTIONS,
    parameters: {
      fstype: "zfs",
      // "csi.storage.k8s.io/fstype": "zfs",
      poolname: "zfspv-pool-hdd",
      compression: "off",
      dedup: "off",
      recordsize: "128k",
      shared: "yes",
    },
    volumeBindingMode: "WaitForFirstConsumer",
  });

  new VolumeSnapshotClass(chart, "host-zfs-snapshot", {
    metadata: { name: "host-zfs-snapshot" },
    driver: "zfs.csi.openebs.io",
    deletionPolicy: VolumeSnapshotClassDeletionPolicy.DELETE,
  });
}
