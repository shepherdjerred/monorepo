import {
  getPvcBackupLabels,
  getPvcBackupPolicy,
} from "@shepherdjerred/homelab/cdk8s/src/backup-policy/pvc-backup-policy.ts";
import { zfsNvmeStorageClass } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-nvme-volume.ts";

export const BLUEMAP_CLAIM = "minecraft-tsmc-bluemap";
const NAMESPACE = "minecraft-tsmc";

/** Keep BlueMap cache storage in the server Application's release. */
export function blueMapStorageResources(): object[] {
  return [
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: {
        name: BLUEMAP_CLAIM,
        namespace: NAMESPACE,
        labels: getPvcBackupLabels(
          getPvcBackupPolicy(NAMESPACE, BLUEMAP_CLAIM),
        ),
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        storageClassName: zfsNvmeStorageClass(NAMESPACE, BLUEMAP_CLAIM),
        resources: { requests: { storage: "128Gi" } },
      },
    },
  ];
}

export function blueMapStorageVolumes(): object[] {
  return [
    {
      volumes: [
        {
          name: "bluemap",
          persistentVolumeClaim: { claimName: BLUEMAP_CLAIM },
        },
      ],
      volumeMounts: [{ name: "bluemap", mountPath: "/data/bluemap" }],
    },
  ];
}
