import type { Chart } from "cdk8s";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { createHostTextfileCollector } from "./textfile-collector.ts";

export async function createSmartctlMonitoring(chart: Chart) {
  const {
    serviceAccount,
    scriptConfigMap: smartmonScript,
    daemonSet: smartctlDaemonSet,
  } = await createHostTextfileCollector(chart, {
    serviceAccountName: "smartctl-service-account",
    configMapName: "smartmon-script",
    collectorName: "smartctl-collector",
    scriptKey: "smartmon.sh",
    scriptRelativePath: "smartmon.sh",
    annotations: {
      "ignore-check.kube-linter.io/sensitive-host-mounts":
        "Required for SMART disk monitoring via /dev, /proc, /sys",
      "ignore-check.kube-linter.io/privileged-container":
        "Required for raw disk device access",
      "ignore-check.kube-linter.io/privilege-escalation-container":
        "Required when privileged is true",
      "ignore-check.kube-linter.io/run-as-non-root":
        "Required for disk access as root",
      "ignore-check.kube-linter.io/no-read-only-root-fs":
        "Required to install smartmontools at runtime",
    },
    image: `docker.io/library/alpine:${versions["library/alpine"]}`,
    shellScript: `
      # Install smartmontools and bash - exit on failure to trigger pod restart
      apk add --no-cache smartmontools bash || exit 1

      # Create textfile collector directory
      mkdir -p /host/var/lib/node_exporter/textfile_collector

      # Copy script to writable location and make executable
      cp /scripts/smartmon.sh /tmp/smartmon.sh
      chmod +x /tmp/smartmon.sh

      # Run the script every 5 minutes
      while true; do
        echo "Collecting SMART metrics using official prometheus-community script..."
        /tmp/smartmon.sh > /host/var/lib/node_exporter/textfile_collector/smartmon.prom.tmp || echo "# SMART collection failed" > /host/var/lib/node_exporter/textfile_collector/smartmon.prom.tmp
        mv /host/var/lib/node_exporter/textfile_collector/smartmon.prom.tmp /host/var/lib/node_exporter/textfile_collector/smartmon.prom
        echo "SMART metrics collected at $(date)"
        sleep 300
      done
      `,
    promFile: "smartmon.prom",
    livenessInitialDelaySeconds: 60,
    livenessPeriodSeconds: 300,
    scriptVolumeId: "script-volume",
    hostMounts: [
      { id: "smartctl-host-dev", hostPath: "/dev", mountPath: "/dev" },
      {
        id: "smartctl-host-proc",
        hostPath: "/proc",
        mountPath: "/host/proc",
        readOnly: true,
      },
      {
        id: "smartctl-host-sys",
        hostPath: "/sys",
        mountPath: "/host/sys",
        readOnly: true,
      },
    ],
    textfileCollectorVolumeId: "smartctl-textfile-collector",
  });

  return { serviceAccount, smartmonScript, smartctlDaemonSet };
}
