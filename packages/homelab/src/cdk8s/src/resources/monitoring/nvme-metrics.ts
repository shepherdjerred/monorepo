import type { Chart } from "cdk8s";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { COLLECTOR_PIP_PACKAGES } from "./collector-packages.ts";
import { createHostTextfileCollector } from "./textfile-collector.ts";

export async function createNvmeMetricsMonitoring(chart: Chart) {
  const {
    serviceAccount,
    scriptConfigMap: nvmeMetricsScript,
    daemonSet: nvmeMetricsDaemonSet,
  } = await createHostTextfileCollector(chart, {
    serviceAccountName: "nvme-metrics-service-account",
    configMapName: "nvme-metrics-script",
    collectorName: "nvme-metrics-collector",
    scriptKey: "nvme_metrics.py",
    scriptRelativePath: "scripts/nvme_metrics.py",
    annotations: {
      "ignore-check.kube-linter.io/sensitive-host-mounts":
        "Required for NVMe device monitoring via /dev",
      "ignore-check.kube-linter.io/privileged-container":
        "Required for NVMe device access",
      "ignore-check.kube-linter.io/privilege-escalation-container":
        "Required when privileged is true",
      "ignore-check.kube-linter.io/run-as-non-root":
        "Required for NVMe device access as root",
      "ignore-check.kube-linter.io/no-read-only-root-fs":
        "Required to install nvme-cli at runtime",
    },
    image: `docker.io/library/python:${versions["library/python"]}`,
    shellScript: `
      # Install dependencies - exit on failure to trigger pod restart
      apk add --no-cache nvme-cli || exit 1
      pip install ${COLLECTOR_PIP_PACKAGES.prometheusClient} || exit 1

      # Create textfile collector directory
      mkdir -p /host/var/lib/node_exporter/textfile_collector

      # Copy script to writable location and make executable
      cp /scripts/nvme_metrics.py /tmp/nvme_metrics.py
      chmod +x /tmp/nvme_metrics.py

      # Run the script every 10 minutes (NVMe metrics don't change too frequently)
      while true; do
        echo "Collecting NVMe metrics..."
        python3 /tmp/nvme_metrics.py > /host/var/lib/node_exporter/textfile_collector/nvme_metrics.prom.tmp || echo "# NVMe metrics collection failed" > /host/var/lib/node_exporter/textfile_collector/nvme_metrics.prom.tmp
        mv /host/var/lib/node_exporter/textfile_collector/nvme_metrics.prom.tmp /host/var/lib/node_exporter/textfile_collector/nvme_metrics.prom
        echo "NVMe metrics collected at $(date)"
        sleep 600
      done
      `,
    promFile: "nvme_metrics.prom",
    livenessInitialDelaySeconds: 120,
    livenessPeriodSeconds: 600,
    scriptVolumeId: "nvme-metrics-script-volume",
    hostMounts: [{ id: "nvme-host-dev", hostPath: "/dev", mountPath: "/dev" }],
    textfileCollectorVolumeId: "nvme-metrics-textfile-collector",
  });

  return { serviceAccount, nvmeMetricsScript, nvmeMetricsDaemonSet };
}
