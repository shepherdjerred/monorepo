import type { Chart } from "cdk8s";
import { createPrometheusMonitoring } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/prometheus.ts";
import { createSmartctlMonitoring } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/smartctl.ts";
import { createNvmeMetricsMonitoring } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/nvme-metrics.ts";
import { createZfsSnapshotsMonitoring } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/zfs-snapshots.ts";
import { createZfsZpoolMonitoring } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/zfs-zpool.ts";
import { createHostCollectorNetworkPolicies } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/host-collector-network-policy.ts";
import { createKubernetesEventExporter } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/kubernetes-event-exporter.ts";
import { createAllGrafanaDashboards } from "@shepherdjerred/homelab/cdk8s/src/resources/grafana/index.ts";
import { createLokiAlertRules } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/loki.ts";
import { createMonitoringAuthGatewayConfigs } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/monitoring-auth-gateways.ts";
import { createKueueMetricsServiceMonitor } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/kueue.ts";
import { createMcRouterMetrics } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/networking/mc-router.ts";
import { createAlloyNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/alloy.ts";
import { createPromtailNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/promtail.ts";

/**
 * The PrometheusRules, Pod/ServiceMonitors and node exporters the Prometheus
 * Application renders beside its Helm values, in the root chart's order.
 */
export async function createPrometheusExporters(chart: Chart): Promise<void> {
  createPrometheusMonitoring(chart);
  const { smartctlDaemonSet } = await createSmartctlMonitoring(chart);
  const { nvmeMetricsDaemonSet } = await createNvmeMetricsMonitoring(chart);
  const { zfsSnapshotsDaemonSet } = await createZfsSnapshotsMonitoring(chart);
  const { zfsZpoolDaemonSet } = await createZfsZpoolMonitoring(chart);
  const collectors = [
    smartctlDaemonSet,
    nvmeMetricsDaemonSet,
    zfsSnapshotsDaemonSet,
    zfsZpoolDaemonSet,
  ];
  createHostCollectorNetworkPolicies(chart, collectors);
  createKubernetesEventExporter(chart);
}

/**
 * Cluster observability baseline: alert rules, monitors, exporters, the
 * gateway Caddyfiles, Loki's ruler ConfigMap and every Grafana dashboard.
 */
export async function createClusterObservability(chart: Chart): Promise<void> {
  createMonitoringAuthGatewayConfigs(chart);
  await createPrometheusExporters(chart);
  createKueueMetricsServiceMonitor(chart);
  createMcRouterMetrics(chart);
  createLokiAlertRules(chart);
  createPromtailNetworkPolicy(chart);
  createAlloyNetworkPolicy(chart);
  createAllGrafanaDashboards(chart);
}
