import * as dashboard from "@grafana/grafana-foundation-sdk/dashboard";
import * as common from "@grafana/grafana-foundation-sdk/common";
import * as stat from "@grafana/grafana-foundation-sdk/stat";
import * as prometheus from "@grafana/grafana-foundation-sdk/prometheus";
import {
  createStatPanel,
  createTimeseriesPanel,
} from "@shepherdjerred/homelab/cdk8s/grafana/shared/dashboard-panels.ts";

type Datasource = { type: string; uid: string };
type BuildFilter = () => string;

export function addMemoryPanels(
  builder: dashboard.DashboardBuilder,
  prometheusDatasource: Datasource,
  buildFilter: BuildFilter,
): void {
  builder.withRow(new dashboard.RowBuilder("Memory and Resource Monitoring"));

  builder.withPanel(
    createStatPanel({
      title: "System Free Memory",
      description: "ZFS reported system free memory",
      datasource: prometheusDatasource,
      query: `node_zfs_arc_arc_sys_free{${buildFilter()}}`,
      legend: "{{instance}}",
      unit: "bytes",
      thresholds: [
        { value: 268_435_456, color: "red" },
        { value: 536_870_912, color: "yellow" },
        { value: 1_073_741_824, color: "green" },
      ],
      gridPos: { x: 0, y: 33, w: 6, h: 4 },
    }),
  );

  builder.withPanel(
    createStatPanel({
      title: "Memory Throttle Count",
      description: "Rate of memory throttling",
      datasource: prometheusDatasource,
      query: `rate(node_zfs_arc_memory_throttle_count{${buildFilter()}}[5m])`,
      legend: "{{instance}}",
      unit: "ops",
      thresholds: [
        { value: 0, color: "green" },
        { value: 10, color: "yellow" },
        { value: 50, color: "red" },
      ],
      gridPos: { x: 6, y: 33, w: 6, h: 4 },
    }),
  );

  builder.withPanel(
    createStatPanel({
      title: "Memory Need Free",
      description: "ZFS memory reclaim pressure indicator",
      datasource: prometheusDatasource,
      query: `node_zfs_arc_arc_need_free{${buildFilter()}}`,
      legend: "{{instance}}",
      unit: "bytes",
      thresholds: [
        { value: 0, color: "green" },
        { value: 1, color: "yellow" },
      ],
      gridPos: { x: 12, y: 33, w: 6, h: 4 },
    }),
  );

  builder.withPanel(
    createStatPanel({
      title: "ABD Page Allocation Retries",
      description: "Rate of ABD page allocation retries",
      datasource: prometheusDatasource,
      query: `rate(node_zfs_abd_scatter_page_alloc_retry{${buildFilter()}}[5m])`,
      legend: "{{instance}}",
      unit: "ops",
      thresholds: [
        { value: 0, color: "green" },
        { value: 50, color: "yellow" },
        { value: 100, color: "red" },
      ],
      gridPos: { x: 18, y: 33, w: 6, h: 4 },
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Memory Metrics Over Time",
      description: "System free memory and memory pressure indicators",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `node_zfs_arc_arc_sys_free{${buildFilter()}}`,
          legend: "System Free",
        },
        {
          query: `node_zfs_arc_arc_need_free{${buildFilter()}}`,
          legend: "Need Free",
        },
        {
          query: `rate(node_zfs_arc_memory_throttle_count{${buildFilter()}}[5m])`,
          legend: "Throttle Rate",
        },
      ],
      unit: "bytes",
      gridPos: { x: 0, y: 37, w: 12, h: 8 },
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "ABD Metrics Over Time",
      description: "ABD allocation metrics",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `rate(node_zfs_abd_scatter_page_alloc_retry{${buildFilter()}}[5m])`,
          legend: "Page Alloc Retries",
        },
        {
          query: `rate(node_zfs_abd_scatter_sg_table_retry{${buildFilter()}}[5m])`,
          legend: "SG Table Retries",
        },
      ],
      unit: "ops",
      gridPos: { x: 12, y: 37, w: 12, h: 8 },
    }),
  );
}

export function addBufferAndAdvancedPanels(
  builder: dashboard.DashboardBuilder,
  prometheusDatasource: Datasource,
  buildFilter: BuildFilter,
): void {
  builder.withRow(new dashboard.RowBuilder("Buffer and Cache Monitoring"));

  builder.withPanel(
    createStatPanel({
      title: "DNode Size",
      description: "ZFS dnode buffer size",
      datasource: prometheusDatasource,
      query: `node_zfs_arc_dnode_size{${buildFilter()}}`,
      legend: "{{instance}}",
      unit: "bytes",
      thresholds: [
        { value: 0, color: "green" },
        { value: 1_073_741_824, color: "yellow" },
        { value: 2_147_483_648, color: "red" },
      ],
      gridPos: { x: 0, y: 61, w: 6, h: 4 },
    }),
  );

  builder.withPanel(
    createStatPanel({
      title: "DBuf Size",
      description: "ZFS data buffer size",
      datasource: prometheusDatasource,
      query: `node_zfs_arc_dbuf_size{${buildFilter()}}`,
      legend: "{{instance}}",
      unit: "bytes",
      thresholds: [
        { value: 0, color: "green" },
        { value: 2_147_483_648, color: "yellow" },
        { value: 4_294_967_296, color: "red" },
      ],
      gridPos: { x: 6, y: 61, w: 6, h: 4 },
    }),
  );

  builder.withPanel(
    createStatPanel({
      title: "Bonus Size",
      description: "ZFS bonus buffer size",
      datasource: prometheusDatasource,
      query: `node_zfs_arc_bonus_size{${buildFilter()}}`,
      legend: "{{instance}}",
      unit: "bytes",
      gridPos: { x: 12, y: 61, w: 6, h: 4 },
    }),
  );

  builder.withPanel(
    new stat.PanelBuilder()
      .title("ABD Linear vs Scatter")
      .description("ABD allocation type distribution")
      .datasource(prometheusDatasource)
      .withTarget(
        new prometheus.DataqueryBuilder()
          .expr(`node_zfs_abd_linear_cnt{${buildFilter()}}`)
          .legendFormat("Linear"),
      )
      .withTarget(
        new prometheus.DataqueryBuilder()
          .expr(`node_zfs_abd_scatter_cnt{${buildFilter()}}`)
          .legendFormat("Scatter"),
      )
      .unit("short")
      .colorMode(common.BigValueColorMode.Value)
      .graphMode(common.BigValueGraphMode.Area)
      .gridPos({ x: 18, y: 61, w: 6, h: 4 }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Buffer Sizes Over Time",
      description: "DNode, DBuf, and Bonus buffer sizes",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `node_zfs_arc_dnode_size{${buildFilter()}}`,
          legend: "DNode",
        },
        {
          query: `node_zfs_arc_dbuf_size{${buildFilter()}}`,
          legend: "DBuf",
        },
        {
          query: `node_zfs_arc_bonus_size{${buildFilter()}}`,
          legend: "Bonus",
        },
      ],
      unit: "bytes",
      gridPos: { x: 0, y: 65, w: 12, h: 8 },
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "ABD Allocation Over Time",
      description: "ABD linear vs scatter counts",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `node_zfs_abd_linear_cnt{${buildFilter()}}`,
          legend: "Linear Count",
        },
        {
          query: `node_zfs_abd_scatter_cnt{${buildFilter()}}`,
          legend: "Scatter Count",
        },
      ],
      unit: "short",
      gridPos: { x: 12, y: 65, w: 12, h: 8 },
    }),
  );
}
