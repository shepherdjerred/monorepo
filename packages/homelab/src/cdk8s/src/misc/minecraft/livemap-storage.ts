import {
  getPvcBackupLabels,
  getPvcBackupPolicy,
} from "@shepherdjerred/homelab/cdk8s/src/backup-policy/pvc-backup-policy.ts";
import { zfsNvmeStorageClass } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-nvme-volume.ts";

export const LIVEMAP_CLAIM = "minecraft-tsmc-livemap";
const NAMESPACE = "minecraft-tsmc";

/**
 * The rendered map. It is not backed up: on an empty volume the server image
 * installs the web app and LiveMap renders every configured map again from the
 * worlds.
 */
export function liveMapStorageResources(): object[] {
  return [
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: {
        name: LIVEMAP_CLAIM,
        namespace: NAMESPACE,
        labels: getPvcBackupLabels(
          getPvcBackupPolicy(NAMESPACE, LIVEMAP_CLAIM),
        ),
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        storageClassName: zfsNvmeStorageClass(NAMESPACE, LIVEMAP_CLAIM),
        resources: { requests: { storage: "128Gi" } },
      },
    },
  ];
}

export function liveMapStorageVolumes(): object[] {
  return [
    {
      volumes: [
        {
          name: "livemap",
          persistentVolumeClaim: { claimName: LIVEMAP_CLAIM },
        },
      ],
      volumeMounts: [{ name: "livemap", mountPath: "/data/livemap" }],
    },
  ];
}
