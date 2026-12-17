import { PrometheusRule } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import type { Chart } from "cdk8s";
import { getHomeAssistantRuleGroups } from "./rules/homeassistant.ts";
import { getVeleroRuleGroups } from "./rules/storage/velero.ts";
import { getArgoCDRuleGroups } from "./rules/platform/argocd.ts";
import { getResourceMonitoringRuleGroups } from "./rules/platform/resource-monitoring.ts";
import { getZfsMonitoringRuleGroups } from "./rules/storage/zfs.ts";
import { getSmartctlRuleGroups } from "./rules/storage/smartctl.ts";
import { getNvmeRuleGroups } from "./rules/storage/nvme.ts";
import { getCiRamPoolRuleGroups } from "./rules/storage/ci-ram-pool.ts";
import { getQBitTorrentRuleGroups } from "./rules/qbittorrent.ts";
import { getStaticSitesRuleGroups } from "./rules/static-sites.ts";
import { getServiceProbeRuleGroups } from "./rules/service-probes.ts";
import { getErrorsRuleGroups } from "./rules/errors.ts";
import { getSeaweedfsRuleGroups } from "./rules/storage/seaweedfs.ts";
import { getArtifactsRuleGroups } from "./rules/platform/artifacts.ts";
import { getMailRuleGroups } from "./rules/mail.ts";
import { getPqKeyExchangeRuleGroups } from "./rules/platform/pq-key-exchange.ts";
import { getSiteHealthRuleGroups } from "./rules/platform/site-health.ts";
import { getAppleAscRuleGroups } from "./rules/platform/apple-asc.ts";
import { getWebInsightsRuleGroups } from "./rules/platform/web-insights.ts";
import { getClusterPkiRuleGroups } from "./rules/platform/cluster-pki.ts";
import { getScoutRuleGroups } from "./rules/scout.ts";
import { getTasknotesRuleGroups } from "./rules/tasknotes.ts";
import { getClusterHygieneRuleGroups } from "./rules/platform/cluster-hygiene.ts";
import { getEtcdCustomRuleGroups } from "./rules/platform/etcd-custom.ts";
import { getZfsMaintenanceRuleGroups } from "./rules/storage/zfs-maintenance.ts";
import { getTemporalRuleGroups } from "./rules/platform/temporal.ts";
import { getStreambotRuleGroups } from "./rules/streambot.ts";
import { getMediaRuleGroups } from "./rules/media/automation.ts";
import { getDiscordPlaysGoalRuleGroups } from "./rules/discord-plays-goal.ts";
import { getAlertDashboardRuleGroups } from "./rules/alert-dashboard.ts";
import { getFlagsRuleGroups } from "./rules/flags.ts";
import { getLlmRuleGroups } from "./rules/llm.ts";
import { getExternalAccountRuleGroups } from "./rules/external-accounts/index.ts";
import { createWoodpeckerMonitoring } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/woodpecker.ts";
import { getOpsSnapshotRuleGroups } from "./rules/ops-snapshot.ts";
import { getJustinRuleGroups } from "./rules/host-automation/justin.ts";
import { getStormBrainRuleGroups } from "./rules/storm-brain.ts";
import { getMinecraftTsmcRuleGroups } from "./rules/games/minecraft-tsmc.ts";
import { createBuildkitdMonitoring } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/buildkitd.ts";
import { createNetworkPolicyEnforcementMonitoring } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/network-policy-enforcement.ts";
import { createObservabilityScrapers } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/observability-scrapers.ts";
import { getAlertingControlRuleGroups } from "./rules/platform/alerting-control.ts";
import { getGlitterLauncherReleaseRuleGroups } from "./rules/glitter-boys-launcher.ts";

export function createPrometheusMonitoring(chart: Chart) {
  createWoodpeckerMonitoring(chart);
  createBuildkitdMonitoring(chart);
  createNetworkPolicyEnforcementMonitoring(chart);
  createObservabilityScrapers(chart);

  new PrometheusRule(chart, "prometheus-justin-rules", {
    metadata: {
      name: "prometheus-justin-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: { groups: getJustinRuleGroups() },
  });

  new PrometheusRule(chart, "prometheus-media-rules", {
    metadata: {
      name: "prometheus-media-rules",
      namespace: "media",
      labels: { release: "prometheus" },
    },
    spec: { groups: getMediaRuleGroups() },
  });

  // The release deadline remains monitored independently of telemetry activation.
  const launcherReleaseGroups = getGlitterLauncherReleaseRuleGroups();
  if (launcherReleaseGroups.length > 0)
    new PrometheusRule(chart, "glitter-launcher-release-rules", {
      // Named explicitly: a generated name would embed the rendering chart id.
      metadata: {
        name: "prometheus-glitter-launcher-release-rules",
        namespace: "prometheus",
        labels: { release: "prometheus" },
      },
      spec: { groups: launcherReleaseGroups },
    });

  // Keep the control signal, but do not let pending informational alerts make
  // InfoInhibitor fire before Alertmanager has received anything to inhibit.
  new PrometheusRule(chart, "prometheus-alerting-control-rules", {
    metadata: {
      name: "prometheus-alerting-control-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getAlertingControlRuleGroups(),
    },
  });

  // Create Home Assistant rules
  new PrometheusRule(chart, "prometheus-homeassistant-rules", {
    metadata: {
      name: "prometheus-homeassistant-rules",
      namespace: "home",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getHomeAssistantRuleGroups(),
    },
  });

  // Create Velero rules
  new PrometheusRule(chart, "prometheus-velero-rules", {
    metadata: {
      name: "prometheus-velero-rules",
      namespace: "velero",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getVeleroRuleGroups(),
    },
  });

  // Create Argo CD rules
  new PrometheusRule(chart, "prometheus-argocd-rules", {
    metadata: {
      name: "prometheus-argocd-rules",
      namespace: "argocd",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getArgoCDRuleGroups(),
    },
  });

  // Create Resource Monitoring rules
  new PrometheusRule(chart, "prometheus-resource-monitoring-rules", {
    metadata: {
      name: "prometheus-resource-monitoring-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getResourceMonitoringRuleGroups(),
    },
  });

  // Create ZFS Monitoring rules
  new PrometheusRule(chart, "prometheus-zfs-monitoring-rules", {
    metadata: {
      name: "prometheus-zfs-monitoring-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getZfsMonitoringRuleGroups(),
    },
  });

  new PrometheusRule(chart, "prometheus-smartctl-rules", {
    metadata: {
      name: "prometheus-smartctl-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getSmartctlRuleGroups(),
    },
  });

  // NVMe-specific wear, spare, media-error, and per-drive write-budget alerts,
  // plus the drive, pool, and amplification write recordings behind them.
  // Complements smartctl-rules: those use smartmon_* metrics (SATA-style) which
  // don't expose SSD wear reliably on Samsung 990 PRO; nvme_* metrics from the
  // node-exporter nvme collector do.
  new PrometheusRule(chart, "prometheus-nvme-rules", {
    metadata: {
      name: "prometheus-nvme-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getNvmeRuleGroups(),
    },
  });

  // liskov's RAM workspace pool: present and ONLINE, with room to write.
  new PrometheusRule(chart, "prometheus-ci-ram-pool-rules", {
    metadata: {
      name: "prometheus-ci-ram-pool-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getCiRamPoolRuleGroups(),
    },
  });

  // Create qBittorrent rules
  new PrometheusRule(chart, "prometheus-qbittorrent-rules", {
    metadata: {
      name: "prometheus-qbittorrent-rules",
      namespace: "media",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getQBitTorrentRuleGroups(),
    },
  });

  // Create static sites rules
  new PrometheusRule(chart, "prometheus-static-sites-rules", {
    metadata: {
      name: "prometheus-static-sites-rules",
      namespace: "s3-static-sites",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getStaticSitesRuleGroups(),
    },
  });

  // Create service-probe rules (blackbox Probe fleet across all namespaces)
  new PrometheusRule(chart, "prometheus-service-probes-rules", {
    metadata: {
      name: "prometheus-service-probes-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getServiceProbeRuleGroups(),
    },
  });

  new PrometheusRule(chart, "prometheus-alert-dashboard-rules", {
    metadata: {
      name: "prometheus-alert-dashboard-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getAlertDashboardRuleGroups(),
    },
  });

  new PrometheusRule(chart, "prometheus-flags-rules", {
    metadata: {
      name: "prometheus-flags-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getFlagsRuleGroups(),
    },
  });

  new PrometheusRule(chart, "prometheus-errors-rules", {
    metadata: {
      name: "prometheus-errors-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getErrorsRuleGroups(),
    },
  });

  // Create SeaweedFS rules (volume-slot exhaustion + volume PVC disk)
  new PrometheusRule(chart, "prometheus-seaweedfs-rules", {
    metadata: {
      name: "prometheus-seaweedfs-rules",
      namespace: "seaweedfs",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getSeaweedfsRuleGroups(),
    },
  });

  // Create cluster PKI rules
  new PrometheusRule(chart, "prometheus-cluster-pki-rules", {
    metadata: {
      name: "prometheus-cluster-pki-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getClusterPkiRuleGroups(),
    },
  });

  // Create Mail rules
  new PrometheusRule(chart, "prometheus-mail-rules", {
    metadata: {
      name: "prometheus-mail-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getMailRuleGroups(),
    },
  });

  // Create Artifacts rules
  new PrometheusRule(chart, "prometheus-artifacts-rules", {
    metadata: {
      name: "prometheus-artifacts-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getArtifactsRuleGroups(),
    },
  });

  // Create Scout rules
  new PrometheusRule(chart, "prometheus-scout-rules", {
    metadata: {
      name: "prometheus-scout-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getScoutRuleGroups(),
    },
  });

  // Create TaskNotes rules
  new PrometheusRule(chart, "prometheus-tasknotes-rules", {
    metadata: {
      name: "prometheus-tasknotes-rules",
      namespace: "tasknotes",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getTasknotesRuleGroups(),
    },
  });

  // Create Cluster Hygiene rules
  new PrometheusRule(chart, "prometheus-cluster-hygiene-rules", {
    metadata: {
      name: "prometheus-cluster-hygiene-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getClusterHygieneRuleGroups(),
    },
  });

  // Create Etcd Custom rules
  new PrometheusRule(chart, "prometheus-etcd-custom-rules", {
    metadata: {
      name: "prometheus-etcd-custom-rules",
      namespace: "kube-system",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getEtcdCustomRuleGroups(),
    },
  });

  // Create ZFS Maintenance rules
  new PrometheusRule(chart, "prometheus-zfs-maintenance-rules", {
    metadata: {
      name: "prometheus-zfs-maintenance-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getZfsMaintenanceRuleGroups(),
    },
  });

  // Create Temporal rules
  new PrometheusRule(chart, "prometheus-temporal-rules", {
    metadata: {
      name: "prometheus-temporal-rules",
      namespace: "temporal",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getTemporalRuleGroups(),
    },
  });

  // Streambot pipeline-health rules (encoder progress, producer/consumer rate mismatch,
  // JS-heap queue accumulation, late-frame send-path signals — authored 2026-06-14 after
  // the 1 s freeze incident).
  new PrometheusRule(chart, "prometheus-streambot-rules", {
    metadata: {
      name: "prometheus-streambot-rules",
      namespace: "media",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getStreambotRuleGroups(),
    },
  });

  // Arcade's Emerald goal-agent harness alerts (stuck goal past the hard
  // runtime cap, paid goal running with the Go-Live stream down).
  new PrometheusRule(chart, "prometheus-arcade-goal-rules", {
    metadata: {
      name: "prometheus-arcade-goal-rules",
      namespace: "arcade",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getDiscordPlaysGoalRuleGroups(),
    },
  });

  new PrometheusRule(chart, "prometheus-llm-rules", {
    metadata: {
      name: "prometheus-llm-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getLlmRuleGroups(),
    },
  });

  new PrometheusRule(chart, "prometheus-pq-key-exchange-rules", {
    metadata: {
      name: "prometheus-pq-key-exchange-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getPqKeyExchangeRuleGroups(),
    },
  });

  new PrometheusRule(chart, "prometheus-site-health-rules", {
    metadata: {
      name: "prometheus-site-health-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getSiteHealthRuleGroups(),
    },
  });

  new PrometheusRule(chart, "prometheus-apple-asc-rules", {
    metadata: {
      name: "prometheus-apple-asc-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getAppleAscRuleGroups(),
    },
  });

  new PrometheusRule(chart, "prometheus-web-insights-rules", {
    metadata: {
      name: "prometheus-web-insights-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getWebInsightsRuleGroups(),
    },
  });

  new PrometheusRule(chart, "prometheus-ops-snapshot-rules", {
    metadata: {
      name: "prometheus-ops-snapshot-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getOpsSnapshotRuleGroups(),
    },
  });

  new PrometheusRule(chart, "prometheus-storm-brain-rules", {
    metadata: {
      name: "prometheus-storm-brain-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getStormBrainRuleGroups(),
    },
  });

  // The Storm game health, scraped by the ServiceMonitor that
  // createMinecraftTsmcResources renders in minecraft-tsmc.
  new PrometheusRule(chart, "prometheus-minecraft-tsmc-rules", {
    metadata: {
      name: "prometheus-minecraft-tsmc-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getMinecraftTsmcRuleGroups(),
    },
  });

  new PrometheusRule(chart, "prometheus-external-accounts-rules", {
    metadata: {
      name: "prometheus-external-accounts-rules",
      namespace: "prometheus",
      labels: { release: "prometheus" },
    },
    spec: {
      groups: getExternalAccountRuleGroups(),
    },
  });
}
