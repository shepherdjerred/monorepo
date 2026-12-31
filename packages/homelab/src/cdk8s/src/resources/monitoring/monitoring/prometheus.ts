import { externalAccountRuleSpecs } from "./external-account-rules.ts";
import {
  PrometheusRule,
  type PrometheusRuleSpecGroups,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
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
import { getChartsRuleGroups } from "./rules/storage/charts.ts";
import { getSeaweedfsRuleGroups } from "./rules/storage/seaweedfs.ts";
import { getArtifactsRuleGroups } from "./rules/platform/artifacts.ts";
import { getFirstPartyConsoleRuleGroups } from "./rules/consoles/first-party-consoles.ts";
import { getConsoleLatencyRuleGroups } from "./rules/consoles/console-latency.ts";
import { getMailRuleGroups } from "./rules/mail.ts";
import { getPqKeyExchangeRuleGroups } from "./rules/platform/pq-key-exchange.ts";
import { getSiteHealthRuleGroups } from "./rules/platform/site-health.ts";
import { getAppleAscRuleGroups } from "./rules/platform/apple-asc.ts";
import { getWebInsightsRuleGroups } from "./rules/platform/web-insights.ts";
import { getClusterPkiRuleGroups } from "./rules/platform/cluster-pki.ts";
import { getScoutRuleGroups } from "./rules/scout.ts";
import { getStarlightKarmaBotRuleGroups } from "@shepherdjerred/homelab/cdk8s/src/resources/starlight-karma-bot/monitoring.ts";
import { getTasknotesRuleGroups } from "./rules/tasknotes.ts";
import { getClusterHygieneRuleGroups } from "./rules/platform/cluster-hygiene.ts";
import { getEtcdCustomRuleGroups } from "./rules/platform/etcd-custom.ts";
import { getZfsMaintenanceRuleGroups } from "./rules/storage/zfs-maintenance.ts";
import { getTemporalRuleGroups } from "./rules/platform/temporal.ts";
import { getStreambotRuleGroups } from "./rules/streambot.ts";
import { getMediaRuleGroups } from "./rules/media/automation.ts";
import { getDiscordPlaysGoalRuleGroups } from "./rules/discord-plays-goal.ts";
import { getAlertDashboardRuleGroups } from "./rules/alert-dashboard.ts";
import { getMergeRuleGroups } from "./rules/merge/merge.ts";
import { getFlagsRuleGroups } from "./rules/flags.ts";
import { getLlmRuleGroups } from "./rules/llm.ts";
import { createWoodpeckerMonitoring } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/woodpecker.ts";
import { getOpsSnapshotRuleGroups } from "./rules/ops-snapshot.ts";
import { getStormBrainRuleGroups } from "./rules/storm-brain.ts";
import { getTheStormRuleGroups } from "./rules/games/the-storm.ts";
import { createBuildkitdMonitoring } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/buildkitd.ts";
import { createNetworkPolicyEnforcementMonitoring } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/network-policy-enforcement.ts";
import { createObservabilityScrapers } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/observability-scrapers.ts";
import { getAlertingControlRuleGroups } from "./rules/platform/alerting-control.ts";
import { getGlitterLauncherReleaseRuleGroups } from "./rules/glitter-boys-launcher.ts";

function addPrometheusRule(
  chart: Chart,
  name: string,
  namespace: string,
  groups: PrometheusRuleSpecGroups[],
): void {
  new PrometheusRule(chart, name, {
    metadata: {
      name,
      namespace,
      labels: { release: "prometheus" },
    },
    spec: { groups },
  });
}

function addArtifactStoreRules(chart: Chart) {
  addPrometheusRule(
    chart,
    "prometheus-artifacts-rules",
    "prometheus",
    getArtifactsRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-charts-rules",
    "prometheus",
    getChartsRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-first-party-consoles-rules",
    "prometheus",
    [...getFirstPartyConsoleRuleGroups(), ...getConsoleLatencyRuleGroups()],
  );
}

function addBotRules(chart: Chart) {
  addPrometheusRule(
    chart,
    "prometheus-scout-rules",
    "prometheus",
    getScoutRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-starlight-karma-bot-rules",
    "prometheus",
    getStarlightKarmaBotRuleGroups(),
  );
}

export function createPrometheusMonitoring(chart: Chart) {
  createWoodpeckerMonitoring(chart);
  createBuildkitdMonitoring(chart);
  createNetworkPolicyEnforcementMonitoring(chart);
  createObservabilityScrapers(chart);

  addPrometheusRule(
    chart,
    "prometheus-media-rules",
    "media",
    getMediaRuleGroups(),
  );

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
  addPrometheusRule(
    chart,
    "prometheus-alerting-control-rules",
    "prometheus",
    getAlertingControlRuleGroups(),
  );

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

  addPrometheusRule(
    chart,
    "prometheus-alert-dashboard-rules",
    "prometheus",
    getAlertDashboardRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-merge-rules",
    "prometheus",
    getMergeRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-flags-rules",
    "prometheus",
    getFlagsRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-errors-rules",
    "prometheus",
    getErrorsRuleGroups(),
  );

  // Create SeaweedFS rules (volume-slot exhaustion + volume PVC disk)
  addPrometheusRule(
    chart,
    "prometheus-seaweedfs-rules",
    "seaweedfs",
    getSeaweedfsRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-cluster-pki-rules",
    "prometheus",
    getClusterPkiRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-mail-rules",
    "prometheus",
    getMailRuleGroups(),
  );
  addArtifactStoreRules(chart);
  addBotRules(chart);
  addPrometheusRule(
    chart,
    "prometheus-tasknotes-rules",
    "tasknotes",
    getTasknotesRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-cluster-hygiene-rules",
    "prometheus",
    getClusterHygieneRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-etcd-custom-rules",
    "kube-system",
    getEtcdCustomRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-zfs-maintenance-rules",
    "prometheus",
    getZfsMaintenanceRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-temporal-rules",
    "temporal",
    getTemporalRuleGroups(),
  );
  // Streambot pipeline-health rules (encoder progress, producer/consumer rate mismatch,
  // JS-heap queue accumulation, late-frame send-path signals — authored 2026-06-14 after
  // the 1 s freeze incident).
  addPrometheusRule(
    chart,
    "prometheus-streambot-rules",
    "media",
    getStreambotRuleGroups(),
  );
  // Arcade's Emerald goal-agent harness alerts (stuck goal past the hard
  // runtime cap, paid goal running with the Go-Live stream down).
  addPrometheusRule(
    chart,
    "prometheus-arcade-goal-rules",
    "arcade",
    getDiscordPlaysGoalRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-llm-rules",
    "prometheus",
    getLlmRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-pq-key-exchange-rules",
    "prometheus",
    getPqKeyExchangeRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-site-health-rules",
    "prometheus",
    getSiteHealthRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-apple-asc-rules",
    "prometheus",
    getAppleAscRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-web-insights-rules",
    "prometheus",
    getWebInsightsRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-ops-snapshot-rules",
    "prometheus",
    getOpsSnapshotRuleGroups(),
  );
  addPrometheusRule(
    chart,
    "prometheus-storm-brain-rules",
    "prometheus",
    getStormBrainRuleGroups(),
  );
  // The Storm game health, scraped by the ServiceMonitor that
  // createMinecraftTsmcResources renders in minecraft-tsmc.
  addPrometheusRule(
    chart,
    "prometheus-minecraft-tsmc-rules",
    "prometheus",
    getTheStormRuleGroups(),
  );
  for (const { name, groups } of externalAccountRuleSpecs()) {
    addPrometheusRule(chart, name, "prometheus", groups);
  }
}
