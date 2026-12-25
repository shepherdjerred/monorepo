import type { Chart } from "cdk8s";
import {
  KubePersistentVolumeClaim,
  Quantity,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  getPvcBackupLabels,
  getPvcBackupPolicy,
} from "@shepherdjerred/homelab/cdk8s/src/backup-policy/pvc-backup-policy.ts";
import { NVME_STORAGE_CLASS } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";

const NAMESPACE = "minecraft-tsmc";
const CLAIM = "datadir-minecraft-tsmc-0";

/**
 * The capacity of The Storm's existing world volume.
 *
 * The server's StatefulSet mounts this claim, but its claim template is
 * immutable and its Application ignores it, so the chart's `dataDir.Size` never
 * reaches the live volume. Declaring the claim beside the server grows it online
 * and leaves the StatefulSet alone. A claim can never shrink.
 *
 * Velero snapshots count against the ZFS quota. With today's retention they
 * should level off near 120 GB beside about 50 GB of live data; 224Gi keeps that
 * below the 75% quota alert (AI-2225).
 */
export function createMinecraftTsmcDataVolume(chart: Chart): void {
  new KubePersistentVolumeClaim(chart, "minecraft-tsmc-data-volume", {
    metadata: {
      name: CLAIM,
      namespace: NAMESPACE,
      labels: getPvcBackupLabels(getPvcBackupPolicy(NAMESPACE, CLAIM)),
      annotations: { "argocd.argoproj.io/sync-options": "Prune=false" },
    },
    spec: {
      accessModes: ["ReadWriteOnce"],
      storageClassName: NVME_STORAGE_CLASS,
      resources: { requests: { storage: Quantity.fromString("224Gi") } },
    },
  });
}
