import type { Chart } from "cdk8s";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { createHostTextfileCollector } from "./textfile-collector.ts";

export async function createZfsZpoolMonitoring(chart: Chart) {
  const {
    serviceAccount,
    scriptConfigMap: zfsZpoolScript,
    daemonSet: zfsZpoolDaemonSet,
  } = await createHostTextfileCollector(chart, {
    serviceAccountName: "zfs-zpool-service-account",
    configMapName: "zfs-zpool-script",
    collectorName: "zfs-zpool-collector",
    scriptKey: "zfs_zpool.sh",
    scriptRelativePath: "scripts/zfs_zpool.sh",
    annotations: {
      "ignore-check.kube-linter.io/sensitive-host-mounts":
        "Required for ZFS monitoring via /dev, /proc, /sys",
      "ignore-check.kube-linter.io/privileged-container":
        "Required for ZFS device access",
      "ignore-check.kube-linter.io/privilege-escalation-container":
        "Required when privileged is true",
      "ignore-check.kube-linter.io/run-as-non-root":
        "Required for ZFS access as root",
      "ignore-check.kube-linter.io/no-read-only-root-fs":
        "Required to install zfs tools at runtime",
    },
    podLabels: { app: "zfs-zpool-collector" },
    image: `docker.io/library/alpine:${versions["library/alpine"]}`,
    shellScript: `
      # Install dependencies - exit on failure to trigger pod restart
      apk add --no-cache zfs bash || exit 1

      # Create textfile collector directory
      mkdir -p /host/var/lib/node_exporter/textfile_collector

      # Copy script to writable location and make executable
      cp /scripts/zfs_zpool.sh /tmp/zfs_zpool.sh
      chmod +x /tmp/zfs_zpool.sh

      # Run the script every 10 minutes (zpool info changes moderately frequently)
      while true; do
        echo "Collecting ZFS zpool metrics..."
        /tmp/zfs_zpool.sh > /host/var/lib/node_exporter/textfile_collector/zfs_zpool.prom.tmp 2>/dev/null || echo "# ZFS zpool collection failed" > /host/var/lib/node_exporter/textfile_collector/zfs_zpool.prom.tmp
        mv /host/var/lib/node_exporter/textfile_collector/zfs_zpool.prom.tmp /host/var/lib/node_exporter/textfile_collector/zfs_zpool.prom
        echo "ZFS zpool metrics collected at $(date)"
        sleep 600
      done
      `,
    promFile: "zfs_zpool.prom",
    livenessInitialDelaySeconds: 120,
    livenessPeriodSeconds: 600,
    scriptVolumeId: "zfs-zpool-script-volume",
    hostMounts: [
      { id: "zfs-zpool-host-dev", hostPath: "/dev", mountPath: "/dev" },
      {
        id: "zfs-zpool-host-proc",
        hostPath: "/proc",
        mountPath: "/host/proc",
        readOnly: true,
      },
      {
        id: "zfs-zpool-host-sys",
        hostPath: "/sys",
        mountPath: "/host/sys",
        readOnly: true,
      },
    ],
    textfileCollectorVolumeId: "zfs-zpool-textfile-collector",
  });

  return { serviceAccount, zfsZpoolScript, zfsZpoolDaemonSet };
}
