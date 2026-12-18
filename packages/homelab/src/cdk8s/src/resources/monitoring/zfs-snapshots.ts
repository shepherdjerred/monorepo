import type { Chart } from "cdk8s";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { COLLECTOR_PIP_PACKAGES } from "./collector-packages.ts";
import { createHostTextfileCollector } from "./textfile-collector.ts";

export async function createZfsSnapshotsMonitoring(chart: Chart) {
  const {
    serviceAccount,
    scriptConfigMap: zfsSnapshotsScript,
    daemonSet: zfsSnapshotsDaemonSet,
  } = await createHostTextfileCollector(chart, {
    serviceAccountName: "zfs-snapshots-service-account",
    configMapName: "zfs-snapshots-script",
    collectorName: "zfs-snapshots-collector",
    scriptKey: "zfs_snapshots.py",
    scriptRelativePath: "scripts/zfs_snapshots.py",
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
    image: `docker.io/library/python:${versions["library/python"]}`,
    shellScript: `
      # Install dependencies - exit on failure to trigger pod restart
      apk add --no-cache zfs || exit 1
      pip install ${COLLECTOR_PIP_PACKAGES.prometheusClient} || exit 1

      # Create textfile collector directory
      mkdir -p /host/var/lib/node_exporter/textfile_collector

      # Copy script to writable location and make executable
      cp /scripts/zfs_snapshots.py /tmp/zfs_snapshots.py
      chmod +x /tmp/zfs_snapshots.py

      # Run the script every 15 minutes (snapshot info doesn't change too frequently)
      while true; do
        echo "Collecting ZFS snapshots metrics..."
        python3 /tmp/zfs_snapshots.py > /host/var/lib/node_exporter/textfile_collector/zfs_snapshots.prom.tmp 2>/dev/null || echo "# ZFS snapshots collection failed" > /host/var/lib/node_exporter/textfile_collector/zfs_snapshots.prom.tmp
        mv /host/var/lib/node_exporter/textfile_collector/zfs_snapshots.prom.tmp /host/var/lib/node_exporter/textfile_collector/zfs_snapshots.prom
        echo "ZFS snapshots metrics collected at $(date)"
        sleep 900
      done
      `,
    promFile: "zfs_snapshots.prom",
    livenessInitialDelaySeconds: 120,
    livenessPeriodSeconds: 900,
    scriptVolumeId: "zfs-snapshots-script-volume",
    hostMounts: [
      { id: "zfs-snapshots-host-dev", hostPath: "/dev", mountPath: "/dev" },
      {
        id: "zfs-snapshots-host-proc",
        hostPath: "/proc",
        mountPath: "/host/proc",
        readOnly: true,
      },
      {
        id: "zfs-snapshots-host-sys",
        hostPath: "/sys",
        mountPath: "/host/sys",
        readOnly: true,
      },
    ],
    textfileCollectorVolumeId: "zfs-snapshots-textfile-collector",
  });

  return { serviceAccount, zfsSnapshotsScript, zfsSnapshotsDaemonSet };
}
