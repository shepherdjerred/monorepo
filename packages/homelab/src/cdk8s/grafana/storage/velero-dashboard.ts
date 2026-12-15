import * as dashboard from "@grafana/grafana-foundation-sdk/dashboard";
import * as common from "@grafana/grafana-foundation-sdk/common";
import { exportDashboardWithHelmEscaping } from "@shepherdjerred/homelab/cdk8s/grafana/dashboard-export.ts";
import { createTimeseriesPanel } from "@shepherdjerred/homelab/cdk8s/grafana/shared/dashboard-panels.ts";
import * as text from "@grafana/grafana-foundation-sdk/text";
import {
  addBackupCoveragePanels,
  addBackupOperationsPanels,
  createVeleroStatPanel,
  VELERO_SUCCESS_RATE_THRESHOLDS,
} from "./velero-panels.ts";

// Helper function to build schedule filter expression
function buildScheduleFilter() {
  return 'schedule=~"$schedule"';
}

// Helper function to build namespace filter expression
function buildNamespaceFilter() {
  return 'namespace=~"$namespace"';
}

function backupEnabledPvcStorage(namespaceFilter: string): string {
  return `kube_persistentvolumeclaim_resource_requests_storage_bytes{${namespaceFilter}} * on(namespace, persistentvolumeclaim) group_left() kube_persistentvolumeclaim_labels{${namespaceFilter},label_velero_io_backup="enabled"}`;
}

const VELERO_ERROR_THRESHOLDS = [
  { value: 0, color: "green" },
  { value: 1, color: "yellow" },
  { value: 5, color: "red" },
];

/**
 * Creates a Grafana dashboard for Velero backup monitoring
 * Shows backup health, storage size, and what is/isn't backed up
 */
export function createVeleroDashboard() {
  // Create Prometheus datasource reference
  const prometheusDatasource = {
    type: "prometheus",
    uid: "Prometheus",
  };

  // Create schedule variable for filtering
  const scheduleVariable = new dashboard.QueryVariableBuilder("schedule")
    .label("Schedule")
    .query('label_values(velero_backup_attempt_total{schedule!=""}, schedule)')
    .datasource(prometheusDatasource)
    .multi(true)
    .includeAll(true)
    .allValue(".*");

  // Create namespace variable for storage monitoring
  const namespaceVariable = new dashboard.QueryVariableBuilder("namespace")
    .label("Namespace")
    .query(
      "label_values(kube_persistentvolumeclaim_resource_requests_storage_bytes, namespace)",
    )
    .datasource(prometheusDatasource)
    .multi(true)
    .includeAll(true)
    .allValue(".*");

  // Build the main dashboard
  const builder = new dashboard.DashboardBuilder("Velero - Backup Monitoring")
    .uid("velero-dashboard")
    .tags(["velero", "backup", "storage", "kubernetes"])
    .time({ from: "now-7d", to: "now" })
    .refresh("30s")
    .timezone("browser")
    .editable()
    .withVariable(scheduleVariable)
    .withVariable(namespaceVariable);

  // Add descriptive text panel
  builder.withPanel(
    new text.PanelBuilder()
      .title("Info")
      .content(
        `## Velero Backup Monitoring
This dashboard provides an overview of Velero backup health, performance, and storage usage.

**If you see panels with 'No data':**

This usually means that Prometheus is not successfully scraping metrics from the Velero pod. Please verify the following:
1. The Velero pod is running and healthy.
2. The Prometheus \`ServiceMonitor\` or scrape configuration for Velero is correct and targeting the Velero pod's \`/metrics\` endpoint on port 8085.
3. Check for metrics like \`velero_backup_attempt_total\` in your Prometheus instance to confirm data is being collected.`,
      )
      .gridPos({ x: 0, y: 0, w: 24, h: 4 }),
  );

  const overallStatusPanel = createVeleroStatPanel(prometheusDatasource, {
    title: "Recorded Failures (24h)",
    description:
      "Recorded failure events in the past 24 hours. Zero is an event count; schedule freshness and missing telemetry are evaluated in Ops maintenance and backup alerts.",
    expr: `sum(increase(velero_backup_failure_total{schedule!=""}[24h]))`,
    legend: "Failures",
    gridPos: { x: 0, y: 4, w: 24, h: 4 },
    graphMode: common.BigValueGraphMode.None,
  }).colorMode(common.BigValueColorMode.None);

  builder.withPanel(overallStatusPanel);

  // Row 1: Backup Health Overview
  builder.withRow(new dashboard.RowBuilder("Backup Health Overview"));

  // Backup Success Rate by Schedule
  builder.withPanel(
    createVeleroStatPanel(prometheusDatasource, {
      title: "Backup Success Rate",
      description: "Percentage of successful backups per schedule",
      // The `> 0` guard drops schedules with zero attempts in the window so
      // the stat renders nothing for them instead of a 0/0 = NaN tile.
      expr: `(sum by (schedule) (increase(velero_backup_success_total{${buildScheduleFilter()}}[7d])) / (sum by (schedule) (increase(velero_backup_attempt_total{${buildScheduleFilter()}}[7d])) > 0)) * 100`,
      legend: "{{schedule}}",
      gridPos: { x: 0, y: 9, w: 6, h: 4 },
      unit: "percent",
      graphMode: common.BigValueGraphMode.Area,
      decimals: 1,
      thresholds: VELERO_SUCCESS_RATE_THRESHOLDS,
    }),
  );

  // Total Backup Attempts (7 days)
  builder.withPanel(
    createVeleroStatPanel(prometheusDatasource, {
      title: "Total Backup Attempts (7d)",
      description: "Total backup attempts in the last 7 days",
      expr: `sum by (schedule) (increase(velero_backup_attempt_total{${buildScheduleFilter()}}[7d]))`,
      legend: "{{schedule}}",
      gridPos: { x: 6, y: 9, w: 6, h: 4 },
    }),
  );

  // Total Successful Backups (7 days)
  builder.withPanel(
    createVeleroStatPanel(prometheusDatasource, {
      title: "Successful Backups (7d)",
      description: "Total successful backups in the last 7 days",
      expr: `sum by (schedule) (increase(velero_backup_success_total{${buildScheduleFilter()}}[7d]))`,
      legend: "{{schedule}}",
      gridPos: { x: 12, y: 9, w: 6, h: 4 },
    }),
  );

  // Total Failed Backups (7 days)
  builder.withPanel(
    createVeleroStatPanel(prometheusDatasource, {
      title: "Failed Backups (7d)",
      description: "Total failed backups in the last 7 days",
      expr: `sum by (schedule) (increase(velero_backup_failure_total{${buildScheduleFilter()}}[7d]))`,
      legend: "{{schedule}}",
      gridPos: { x: 18, y: 9, w: 6, h: 4 },
      thresholds: VELERO_ERROR_THRESHOLDS,
    }),
  );

  // Row 2: Schedule Status
  builder.withRow(new dashboard.RowBuilder("Schedule Status"));

  // Last Successful Backup Time
  builder.withPanel(
    createVeleroStatPanel(prometheusDatasource, {
      title: "Last Successful Backup",
      description: "Time since last successful backup per schedule",
      expr: `time() - velero_backup_last_successful_timestamp{${buildScheduleFilter()}}`,
      legend: "{{schedule}}",
      gridPos: { x: 0, y: 13, w: 6, h: 4 },
      unit: "dtdurations",
      graphMode: common.BigValueGraphMode.None,
    }),
  );

  // Total Backup Items
  builder.withPanel(
    createVeleroStatPanel(prometheusDatasource, {
      title: "Total Backup Items",
      description: "Total items backed up per schedule",
      expr: `velero_backup_items_total{${buildScheduleFilter()}}`,
      legend: "{{schedule}}",
      gridPos: { x: 6, y: 13, w: 6, h: 4 },
    }),
  );

  // Backup Item Errors
  builder.withPanel(
    createVeleroStatPanel(prometheusDatasource, {
      title: "Backup Item Errors",
      description: "Number of items with errors per schedule",
      expr: `velero_backup_items_errors{${buildScheduleFilter()}}`,
      legend: "{{schedule}}",
      gridPos: { x: 12, y: 13, w: 6, h: 4 },
      thresholds: VELERO_ERROR_THRESHOLDS,
    }),
  );

  // Backup Success Status (Current)
  builder.withPanel(
    createVeleroStatPanel(prometheusDatasource, {
      title: "Completed Backups (1h)",
      description:
        "Completed backup events in the past hour. A zero count is normal between scheduled runs and does not determine backup health.",
      expr: `sum by (schedule) (increase(velero_backup_success_total{${buildScheduleFilter()}}[1h]))`,
      legend: "{{schedule}}",
      gridPos: { x: 18, y: 13, w: 6, h: 4 },
    }).colorMode(common.BigValueColorMode.None),
  );

  // Row 3: Backup Performance
  builder.withRow(new dashboard.RowBuilder("Backup Performance"));

  // Backup Duration (95th percentile)
  builder.withPanel(
    createTimeseriesPanel({
      title: "Average Backup Duration",
      description: "Average time taken for backups to complete",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `sum(rate(velero_backup_duration_seconds_sum{${buildScheduleFilter()}}[5m])) by (schedule) / sum(rate(velero_backup_duration_seconds_count{${buildScheduleFilter()}}[5m])) by (schedule)`,
          legend: "{{schedule}}",
        },
      ],
      unit: "s",
      gridPos: { x: 0, y: 21, w: 12, h: 8 },
    }),
  );

  // Backup Success Rate Over Time
  builder.withPanel(
    createTimeseriesPanel({
      title: "Backup Success Rate Over Time",
      description: "Percentage of successful backups",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `(sum by (schedule) (rate(velero_backup_success_total{${buildScheduleFilter()}}[5m])) / (sum by (schedule) (rate(velero_backup_attempt_total{${buildScheduleFilter()}}[5m])) > 0)) * 100`,
          legend: "{{schedule}}",
        },
      ],
      unit: "percent",
      decimals: 1,
      thresholds: VELERO_SUCCESS_RATE_THRESHOLDS,
      gridPos: { x: 12, y: 21, w: 12, h: 8 },
    }),
  );

  // Backup Attempt Rate
  builder.withPanel(
    createTimeseriesPanel({
      title: "Backup Attempt Rate",
      description: "Number of backup attempts per hour",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `sum by (schedule) (rate(velero_backup_attempt_total{${buildScheduleFilter()}}[5m])) * 3600`,
          legend: "{{schedule}}",
        },
      ],
      unit: "ops/hr",
      gridPos: { x: 0, y: 29, w: 12, h: 8 },
    }),
  );

  // Backup Item Error Rate
  builder.withPanel(
    createTimeseriesPanel({
      title: "Backup Item Error Rate",
      description: "Percentage of backup items with errors",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `(sum by (schedule) (velero_backup_items_errors{${buildScheduleFilter()}}) / sum by (schedule) (velero_backup_items_total{${buildScheduleFilter()}})) * 100`,
          legend: "{{schedule}}",
        },
      ],
      unit: "percent",
      decimals: 2,
      thresholds: VELERO_ERROR_THRESHOLDS,
      gridPos: { x: 12, y: 29, w: 12, h: 8 },
    }),
  );

  // Row 4: Storage Size Monitoring
  builder.withRow(new dashboard.RowBuilder("PVC Storage Monitoring"));

  builder.withPanel(
    createVeleroStatPanel(prometheusDatasource, {
      title: "Backup-Enabled PVC Storage",
      description: "Requested storage for PVCs explicitly included in Velero",
      expr: `sum(${backupEnabledPvcStorage(buildNamespaceFilter())})`,
      legend: "Total",
      gridPos: { x: 0, y: 37, w: 6, h: 4 },
      unit: "bytes",
    }),
  );

  builder.withPanel(
    createVeleroStatPanel(prometheusDatasource, {
      title: "Backup-Enabled Storage by Namespace",
      description: "Velero-included requested PVC storage by namespace",
      expr: `sum by (namespace) (${backupEnabledPvcStorage(buildNamespaceFilter())})`,
      legend: "{{namespace}}",
      gridPos: { x: 6, y: 37, w: 6, h: 4 },
      unit: "bytes",
    }),
  );

  builder.withPanel(
    createVeleroStatPanel(prometheusDatasource, {
      title: "Backup-Enabled PVC Count",
      description: "PVCs whose source-defined Velero policy is enabled",
      expr: `count(${backupEnabledPvcStorage(buildNamespaceFilter())})`,
      legend: "PVCs",
      gridPos: { x: 12, y: 37, w: 6, h: 4 },
      unit: "short",
    }),
  );

  builder.withPanel(
    createVeleroStatPanel(prometheusDatasource, {
      title: "Healthy Schedules",
      description: "Velero schedules whose latest backup status is successful.",
      expr: `count(max by (schedule) (velero_backup_last_status{${buildScheduleFilter()}}) == 1) or on() vector(0)`,
      legend: "healthy",
      gridPos: { x: 18, y: 37, w: 6, h: 4 },
      unit: "short",
      graphMode: common.BigValueGraphMode.None,
      thresholds: [
        { value: 0, color: "red" },
        { value: 1, color: "green" },
      ],
    }),
  );

  // Storage Size Over Time
  builder.withPanel(
    createTimeseriesPanel({
      title: "Backup-Enabled PVC Storage Over Time",
      description: "Total requested storage explicitly included in Velero",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `sum(${backupEnabledPvcStorage(buildNamespaceFilter())})`,
          legend: "Backup-enabled PVCs",
        },
      ],
      unit: "bytes",
      gridPos: { x: 0, y: 41, w: 12, h: 8 },
    }),
  );

  // Storage by Namespace Over Time
  builder.withPanel(
    createTimeseriesPanel({
      title: "Backup-Enabled Storage by Namespace Over Time",
      description: "Velero-included requested PVC storage by namespace",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `sum by (namespace) (${backupEnabledPvcStorage(buildNamespaceFilter())})`,
          legend: "{{namespace}}",
        },
      ],
      unit: "bytes",
      gridPos: { x: 12, y: 41, w: 12, h: 8 },
    }),
  );

  // Backup coverage and operations panels
  addBackupCoveragePanels(builder, prometheusDatasource, buildNamespaceFilter);
  addBackupOperationsPanels(builder, prometheusDatasource);

  return builder.build();
}

/**
 * Exports the dashboard as JSON string for use in ConfigMaps or API calls
 */
export function exportVeleroDashboardJson(): string {
  const dashboardModel = createVeleroDashboard();
  return exportDashboardWithHelmEscaping(dashboardModel);
}
