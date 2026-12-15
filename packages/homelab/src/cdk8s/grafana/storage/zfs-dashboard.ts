import * as dashboard from "@grafana/grafana-foundation-sdk/dashboard";
import * as common from "@grafana/grafana-foundation-sdk/common";
import * as stat from "@grafana/grafana-foundation-sdk/stat";
import * as prometheus from "@grafana/grafana-foundation-sdk/prometheus";
import { exportDashboardWithHelmEscaping } from "@shepherdjerred/homelab/cdk8s/grafana/dashboard-export.ts";
import {
  createAbsoluteThresholds,
  createStatPanel,
  createTimeseriesPanel,
} from "@shepherdjerred/homelab/cdk8s/grafana/shared/dashboard-panels.ts";
import {
  addMemoryPanels,
  addBufferAndAdvancedPanels,
} from "./zfs-dashboard-panels.ts";
import { addPerformancePanels } from "./zfs-dashboard-performance-panels.ts";
import { addAdvancedMetricsPanels } from "./zfs-dashboard-advanced-panels.ts";
import { addStorageCapacityPanels } from "./storage-capacity-panels.ts";

// Helper function to build filter expression
function buildFilter() {
  return 'instance=~"$instance"';
}

const ARC_HIT_RATE_THRESHOLDS = [
  { value: 0, color: "red" },
  { value: 70, color: "yellow" },
  { value: 85, color: "green" },
];

// TODO: grafana is not creating this one

/**
 * Creates a Grafana dashboard for ZFS monitoring
 * Tracks ARC, L2ARC, memory, performance, and health metrics
 */
export function createZfsDashboard() {
  // Create Prometheus datasource reference
  const prometheusDatasource = {
    type: "prometheus",
    uid: "Prometheus",
  };

  // Create instance variable for filtering
  const instanceVariable = new dashboard.QueryVariableBuilder("instance")
    .label("Instance")
    .query("label_values(node_zfs_arc_hits, instance)")
    .datasource(prometheusDatasource)
    .multi(true)
    .includeAll(true)
    .allValue(".*");

  const volumeVariable = new dashboard.QueryVariableBuilder("volume")
    .label("PVC")
    .query(
      "label_values(kubelet_volume_stats_capacity_bytes, persistentvolumeclaim)",
    )
    .datasource(prometheusDatasource)
    .multi(true)
    .includeAll(true)
    .allValue(".*");

  // Build the main dashboard
  const builder = new dashboard.DashboardBuilder("ZFS - Storage Monitoring")
    .uid("zfs-dashboard")
    .tags(["zfs", "storage", "arc", "l2arc", "performance"])
    .time({ from: "now-24h", to: "now" })
    .refresh("30s")
    .timezone("browser")
    .editable()
    .withVariable(instanceVariable)
    .withVariable(volumeVariable);

  const arcHitRateExpr = `(rate(node_zfs_arc_hits{${buildFilter()}}[5m]) / (rate(node_zfs_arc_hits{${buildFilter()}}[5m]) + rate(node_zfs_arc_demand_data_misses{${buildFilter()}}[5m]) + rate(node_zfs_arc_demand_metadata_misses{${buildFilter()}}[5m]))) * 100`;

  // Row 0: Scrub Status
  builder.withRow(new dashboard.RowBuilder("Scrub Status"));

  // Last Scrub (days ago) per pool
  builder.withPanel(
    createStatPanel({
      title: "Last Scrub (days ago)",
      description:
        "Days since last completed scrub per pool. Red > 14d, yellow > 7d.",
      datasource: prometheusDatasource,
      query:
        "((time() - zfs_zpool_last_scrub_completion_timestamp) / 86400) and zfs_zpool_last_scrub_completion_timestamp > 0",
      legend: "{{zpool_name}}",
      unit: "d",
      decimals: 1,
      graphMode: common.BigValueGraphMode.None,
      thresholds: [
        { value: 0, color: "green" },
        { value: 7, color: "yellow" },
        { value: 14, color: "red" },
      ],
      gridPos: { x: 0, y: 1, w: 12, h: 4 },
    }),
  );

  // Scrub State per pool
  builder.withPanel(
    new stat.PanelBuilder()
      .title("Scrub State")
      .description("0 = idle, 1 = scrubbing, 2 = resilvering")
      .datasource(prometheusDatasource)
      .withTarget(
        new prometheus.DataqueryBuilder()
          .expr("zfs_zpool_scan_state")
          .legendFormat("{{zpool_name}}"),
      )
      .colorMode(common.BigValueColorMode.Value)
      .graphMode(common.BigValueGraphMode.None)
      .thresholds(
        createAbsoluteThresholds([
          { value: 0, color: "green" },
          { value: 1, color: "blue" },
          { value: 2, color: "orange" },
        ]),
      )
      .gridPos({ x: 12, y: 1, w: 12, h: 4 }),
  );

  // Row 1: ARC Overview
  builder.withRow(new dashboard.RowBuilder("ARC Overview"));

  // ARC Hit Rate
  builder.withPanel(
    createStatPanel({
      title: "ARC Hit Rate",
      description: "Percentage of ARC hits vs misses (should be >85%)",
      datasource: prometheusDatasource,
      query: arcHitRateExpr,
      legend: "{{instance}}",
      unit: "percent",
      decimals: 1,
      thresholds: ARC_HIT_RATE_THRESHOLDS,
      gridPos: { x: 0, y: 1, w: 6, h: 4 },
    }),
  );

  // ARC Size
  builder.withPanel(
    new stat.PanelBuilder()
      .title("ARC Size")
      .description("Current ARC size vs maximum")
      .datasource(prometheusDatasource)
      .withTarget(
        new prometheus.DataqueryBuilder()
          .expr(`node_zfs_arc_c{${buildFilter()}}`)
          .legendFormat("Current"),
      )
      .withTarget(
        new prometheus.DataqueryBuilder()
          .expr(`node_zfs_arc_c_max{${buildFilter()}}`)
          .legendFormat("Maximum"),
      )
      .unit("bytes")
      .colorMode(common.BigValueColorMode.Value)
      .graphMode(common.BigValueGraphMode.Area)
      .gridPos({ x: 6, y: 1, w: 6, h: 4 }),
  );

  // ARC Size Percentage
  builder.withPanel(
    createStatPanel({
      title: "ARC Size % of Max",
      description: "ARC size as percentage of maximum",
      datasource: prometheusDatasource,
      query: `(node_zfs_arc_c{${buildFilter()}} / node_zfs_arc_c_max{${buildFilter()}}) * 100`,
      legend: "{{instance}}",
      unit: "percent",
      decimals: 1,
      thresholds: [
        { value: 0, color: "green" },
        { value: 95, color: "yellow" },
        { value: 100, color: "red" },
      ],
      gridPos: { x: 12, y: 1, w: 6, h: 4 },
    }),
  );

  // ARC Metadata Usage
  builder.withPanel(
    createStatPanel({
      title: "ARC Metadata Usage",
      description: "Metadata usage as percentage of ARC",
      datasource: prometheusDatasource,
      query: `(node_zfs_arc_arc_meta_used{${buildFilter()}} / node_zfs_arc_c{${buildFilter()}}) * 100`,
      legend: "{{instance}}",
      unit: "percent",
      decimals: 1,
      thresholds: [
        { value: 0, color: "green" },
        { value: 75, color: "yellow" },
        { value: 100, color: "red" },
      ],
      gridPos: { x: 18, y: 1, w: 6, h: 4 },
    }),
  );

  // Row 2: ARC Performance
  builder.withRow(new dashboard.RowBuilder("ARC Performance"));

  // ARC Hit Rate Over Time
  builder.withPanel(
    createTimeseriesPanel({
      title: "ARC Hit Rate Over Time",
      description: "ARC hit rate percentage",
      datasource: prometheusDatasource,
      targets: [{ query: arcHitRateExpr, legend: "Hit Rate" }],
      unit: "percent",
      decimals: 1,
      thresholds: ARC_HIT_RATE_THRESHOLDS,
      gridPos: { x: 0, y: 5, w: 12, h: 8 },
    }),
  );

  // ARC Size Over Time
  builder.withPanel(
    createTimeseriesPanel({
      title: "ARC Size Over Time",
      description: "ARC size vs maximum",
      datasource: prometheusDatasource,
      targets: [
        { query: `node_zfs_arc_c{${buildFilter()}}`, legend: "Current" },
        { query: `node_zfs_arc_c_max{${buildFilter()}}`, legend: "Maximum" },
        { query: `node_zfs_arc_c_min{${buildFilter()}}`, legend: "Minimum" },
      ],
      unit: "bytes",
      gridPos: { x: 12, y: 5, w: 12, h: 8 },
    }),
  );

  // ARC Hits and Misses Rate
  builder.withPanel(
    createTimeseriesPanel({
      title: "ARC Hits and Misses Rate",
      description: "Rate of ARC hits and misses",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `rate(node_zfs_arc_hits{${buildFilter()}}[5m])`,
          legend: "Hits",
        },
        {
          query: `rate(node_zfs_arc_demand_data_misses{${buildFilter()}}[5m]) + rate(node_zfs_arc_demand_metadata_misses{${buildFilter()}}[5m])`,
          legend: "Misses",
        },
      ],
      unit: "ops",
      gridPos: { x: 0, y: 13, w: 12, h: 8 },
    }),
  );

  // ARC Eviction Rate
  builder.withPanel(
    createTimeseriesPanel({
      title: "ARC Eviction Rate",
      description: "Rate of ARC evictions",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `rate(node_zfs_arc_deleted{${buildFilter()}}[5m])`,
          legend: "Evictions/s",
        },
      ],
      unit: "ops",
      thresholds: [
        { value: 0, color: "green" },
        { value: 1000, color: "yellow" },
        { value: 5000, color: "red" },
      ],
      gridPos: { x: 12, y: 13, w: 12, h: 8 },
    }),
  );

  // Rows 3-6: Memory, Performance, Buffer, and Advanced panels.
  // No L2ARC row: the pool has no L2ARC device and the ~99% ARC hit rate
  // doesn't warrant one, so those panels could only ever render 0/0 = NaN.
  addMemoryPanels(builder, prometheusDatasource, buildFilter);
  addPerformancePanels(builder, prometheusDatasource, buildFilter);
  addBufferAndAdvancedPanels(builder, prometheusDatasource, buildFilter);
  addAdvancedMetricsPanels(builder, prometheusDatasource, buildFilter);
  addStorageCapacityPanels(builder);

  return builder.build();
}

/**
 * Exports the dashboard as JSON string for use in ConfigMaps or API calls
 */
export function exportZfsDashboardJson(): string {
  const dashboardModel = createZfsDashboard();
  return exportDashboardWithHelmEscaping(dashboardModel);
}
