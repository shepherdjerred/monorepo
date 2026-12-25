import {
  getPvcBackupLabels,
  getPvcBackupPolicy,
} from "@shepherdjerred/homelab/cdk8s/src/backup-policy/pvc-backup-policy.ts";
import { zfsNvmeStorageClass } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-nvme-volume.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

const LEGACY_RENDER_CLAIM = "minecraft-tsmc-bluemap";
export const LIVEMAP_CLAIM = "minecraft-tsmc-livemap";
const NAMESPACE = "minecraft-tsmc";
const migration = await Bun.file(
  new URL("livemap-storage/livemap.py", import.meta.url),
).text();

/** Retain the original claim alongside its replacement. Neither is backed up. */
export function liveMapStorageResources(): object[] {
  return [
    ...[LEGACY_RENDER_CLAIM, LIVEMAP_CLAIM].map((claimName) => ({
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: {
        name: claimName,
        namespace: NAMESPACE,
        labels: getPvcBackupLabels(getPvcBackupPolicy(NAMESPACE, claimName)),
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        storageClassName: zfsNvmeStorageClass(NAMESPACE, claimName),
        resources: { requests: { storage: "128Gi" } },
      },
    })),
    {
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: { name: `${LIVEMAP_CLAIM}-migration`, namespace: NAMESPACE },
      data: { "livemap.py": migration },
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
        {
          name: "livemap-source",
          persistentVolumeClaim: {
            claimName: LEGACY_RENDER_CLAIM,
            readOnly: true,
          },
        },
        {
          name: "livemap-migration",
          configMap: { name: `${LIVEMAP_CLAIM}-migration` },
        },
      ],
      volumeMounts: [{ name: "livemap", mountPath: "/data/livemap" }],
    },
  ];
}

/** StatefulSet replacement has stopped the previous Paper process before this copy starts. */
export function liveMapStorageInit(): object {
  return {
    name: "migrate-livemap",
    // The server's pinned upstream base supplies Python without runtime credentials.
    // Avoid a nested Helm template: the parent apps chart also renders these values.
    image: `itzg/minecraft-server:${versions["itzg/minecraft-server"]}`,
    command: [
      "python3",
      "/migration/livemap.py",
      "--source",
      "/source",
      "--destination",
      "/cache",
    ],
    securityContext: {
      allowPrivilegeEscalation: false,
      readOnlyRootFilesystem: true,
      // Read the stopped cache and retain Paper's file owner and mode.
      capabilities: {
        drop: ["ALL"],
        add: ["CHOWN", "DAC_OVERRIDE", "FOWNER", "FSETID"],
      },
    },
    resources: {
      requests: { cpu: "100m", memory: "256Mi" },
      limits: { memory: "1Gi" },
    },
    volumeMounts: [
      { name: "livemap-source", mountPath: "/source", readOnly: true },
      { name: "livemap", mountPath: "/cache" },
      { name: "livemap-migration", mountPath: "/migration", readOnly: true },
    ],
  };
}
