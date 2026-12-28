import type { Chart } from "cdk8s";
import { exportFeatureFlagsDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/feature-flags-dashboard.ts";
import { exportExternalAccountsDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/external-accounts-dashboard.ts";
import { exportCiCapacityDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/shared/ci-capacity-dashboard.ts";
import { ConfigMap } from "cdk8s-plus-31";
import { exportAiProviderDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/ai/ai-provider-dashboard.ts";
import { exportScoutDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/scout/scout-dashboard.ts";
import { exportScoutDurableDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/scout/scout-durable-dashboard.ts";
import { exportSmartctlDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/storage/smartctl-dashboard.ts";
import { exportVeleroDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/storage/velero-dashboard.ts";
import { exportTasknotesDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/tasknotes-dashboard.ts";
import { exportBuildkitdDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/buildkitd-dashboard.ts";
import { exportZfsDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/storage/zfs-dashboard.ts";
import { exportTemporalDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/temporal/temporal-dashboard.ts";
import { exportStreambotDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/streambot/streambot-dashboard.ts";
import { exportStreambotVoiceDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/streambot/streambot-voice-dashboard.ts";
import { exportStreambotWebDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/streambot/streambot-web-dashboard.ts";
import { exportStaticSiteProbesDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/static-site-probes-dashboard.ts";
import { exportWebInsightsDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/web-insights-dashboard.ts";
import { exportDiscordPlaysDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/discord-plays-dashboard.ts";
import { exportAlertDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/alert-dashboard.ts";
import { exportNetworkPolicyEnforcementDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/network-policy-enforcement-dashboard.ts";
import { exportMinecraftTsmcDashboardJson } from "@shepherdjerred/homelab/cdk8s/grafana/minecraft-tsmc-dashboard.ts";

/**
 * Dashboard configuration for creating Grafana dashboard ConfigMaps
 */
type DashboardConfig = {
  /** Unique ID for the CDK8s resource */
  id: string;
  /** ConfigMap name in Kubernetes */
  name: string;
  /** JSON filename for the dashboard */
  jsonFilename: string;
  /** Function that exports the dashboard JSON */
  exportFn: () => string;
};

/**
 * Generic function to create a Kubernetes ConfigMap for a Grafana dashboard
 * The ConfigMap will be automatically discovered by Grafana's sidecar container
 * and provisioned into Grafana
 */
function createDashboardConfigMap(chart: Chart, config: DashboardConfig) {
  const dashboardJson = config.exportFn();

  new ConfigMap(chart, config.id, {
    metadata: {
      name: config.name,
      namespace: "prometheus",
      labels: {
        // Only curated homelab dashboards are imported by the Grafana sidecar.
        homelab_grafana_dashboard: "1",
        app: "grafana",
      },
    },
    data: {
      [config.jsonFilename]: dashboardJson,
    },
  });
}

/**
 * All available Grafana dashboards
 */
const AI_PROVIDER_DASHBOARD: DashboardConfig = {
  id: "ai-provider-dashboard-configmap",
  name: "ai-provider-dashboard",
  jsonFilename: "ai-provider.json",
  exportFn: exportAiProviderDashboardJson,
};

const SCOUT_DASHBOARD: DashboardConfig = {
  id: "scout-dashboard-configmap",
  name: "scout-for-lol-dashboard",
  jsonFilename: "scout-for-lol.json",
  exportFn: exportScoutDashboardJson,
};

const SCOUT_DURABLE_DASHBOARD: DashboardConfig = {
  id: "scout-durable-dashboard-configmap",
  name: "scout-for-lol-durable-dashboard",
  jsonFilename: "scout-for-lol-durable.json",
  exportFn: exportScoutDurableDashboardJson,
};

const SMARTCTL_DASHBOARD: DashboardConfig = {
  id: "smartctl-dashboard-configmap",
  name: "smartctl-dashboard",
  jsonFilename: "smartctl.json",
  exportFn: exportSmartctlDashboardJson,
};

const VELERO_DASHBOARD: DashboardConfig = {
  id: "velero-dashboard-configmap",
  name: "velero-dashboard",
  jsonFilename: "velero.json",
  exportFn: exportVeleroDashboardJson,
};

const TASKNOTES_DASHBOARD: DashboardConfig = {
  id: "tasknotes-dashboard-configmap",
  name: "tasknotes-dashboard",
  jsonFilename: "tasknotes.json",
  exportFn: exportTasknotesDashboardJson,
};

const ZFS_DASHBOARD: DashboardConfig = {
  id: "zfs-dashboard-configmap",
  name: "zfs-dashboard",
  jsonFilename: "zfs.json",
  exportFn: exportZfsDashboardJson,
};

// Kueue capacity and admission panels plus the Woodpecker CI I/O panels.
const CI_CAPACITY_DASHBOARD: DashboardConfig = {
  id: "ci-capacity-dashboard-configmap",
  name: "ci-capacity-dashboard",
  jsonFilename: "ci-capacity.json",
  exportFn: exportCiCapacityDashboardJson,
};

const BUILDKITD_DASHBOARD: DashboardConfig = {
  id: "buildkitd-dashboard-configmap",
  name: "buildkitd-dashboard",
  jsonFilename: "buildkitd.json",
  exportFn: exportBuildkitdDashboardJson,
};

const TEMPORAL_DASHBOARD: DashboardConfig = {
  id: "temporal-dashboard-configmap",
  name: "temporal-dashboard",
  jsonFilename: "temporal.json",
  exportFn: exportTemporalDashboardJson,
};

const STATIC_SITE_PROBES_DASHBOARD: DashboardConfig = {
  id: "static-site-probes-dashboard-configmap",
  name: "static-site-probes-dashboard",
  jsonFilename: "static-site-probes.json",
  exportFn: exportStaticSiteProbesDashboardJson,
};

const WEB_INSIGHTS_DASHBOARD: DashboardConfig = {
  id: "web-insights-dashboard-configmap",
  name: "web-insights-dashboard",
  jsonFilename: "web-insights.json",
  exportFn: exportWebInsightsDashboardJson,
};

const STREAMBOT_DASHBOARD: DashboardConfig = {
  id: "streambot-dashboard-configmap",
  name: "streambot-dashboard",
  jsonFilename: "streambot.json",
  exportFn: exportStreambotDashboardJson,
};

const STREAMBOT_VOICE_DASHBOARD: DashboardConfig = {
  id: "streambot-voice-dashboard-configmap",
  name: "streambot-voice-dashboard",
  jsonFilename: "streambot-voice.json",
  exportFn: exportStreambotVoiceDashboardJson,
};

const STREAMBOT_WEB_DASHBOARD: DashboardConfig = {
  id: "streambot-web-dashboard-configmap",
  name: "streambot-web-dashboard",
  jsonFilename: "streambot-web.json",
  exportFn: exportStreambotWebDashboardJson,
};

const DISCORD_PLAYS_DASHBOARD: DashboardConfig = {
  id: "discord-plays-dashboard-configmap",
  name: "discord-plays-dashboard",
  jsonFilename: "discord-plays.json",
  exportFn: exportDiscordPlaysDashboardJson,
};

export const ALL_DASHBOARDS: DashboardConfig[] = [
  {
    id: "alert-dashboard-configmap",
    name: "alert-dashboard",
    jsonFilename: "alert-dashboard.json",
    exportFn: exportAlertDashboardJson,
  },
  AI_PROVIDER_DASHBOARD,
  {
    id: "feature-flags-dashboard-configmap",
    name: "feature-flags-dashboard",
    jsonFilename: "feature-flags.json",
    exportFn: exportFeatureFlagsDashboardJson,
  },
  BUILDKITD_DASHBOARD,
  CI_CAPACITY_DASHBOARD,
  DISCORD_PLAYS_DASHBOARD,
  {
    id: "external-accounts-dashboard-configmap",
    name: "external-accounts-dashboard",
    jsonFilename: "external-accounts.json",
    exportFn: exportExternalAccountsDashboardJson,
  },
  {
    id: "minecraft-tsmc-dashboard-configmap",
    name: "minecraft-tsmc-dashboard",
    jsonFilename: "minecraft-tsmc.json",
    exportFn: exportMinecraftTsmcDashboardJson,
  },
  {
    id: "network-policy-enforcement-dashboard-configmap",
    name: "network-policy-enforcement-dashboard",
    jsonFilename: "network-policy-enforcement.json",
    exportFn: exportNetworkPolicyEnforcementDashboardJson,
  },
  SCOUT_DASHBOARD,
  SCOUT_DURABLE_DASHBOARD,
  SMARTCTL_DASHBOARD,
  STATIC_SITE_PROBES_DASHBOARD,
  STREAMBOT_DASHBOARD,
  STREAMBOT_VOICE_DASHBOARD,
  STREAMBOT_WEB_DASHBOARD,
  TASKNOTES_DASHBOARD,
  TEMPORAL_DASHBOARD,
  VELERO_DASHBOARD,
  WEB_INSIGHTS_DASHBOARD,
  ZFS_DASHBOARD,
];

/**
 * Creates all Grafana dashboard ConfigMaps
 * Call this function once to provision all dashboards
 */
export function createAllGrafanaDashboards(chart: Chart) {
  ALL_DASHBOARDS.forEach((dashboard) => {
    createDashboardConfigMap(chart, dashboard);
  });
}
