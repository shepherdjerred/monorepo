import * as dashboard from "@grafana/grafana-foundation-sdk/dashboard";
import { createTimeseriesPanel } from "@shepherdjerred/homelab/cdk8s/grafana/shared/dashboard-panels.ts";

type Datasource = { type: string; uid: string };
type BuildFilter = () => string;

const SKIP_RATE_THRESHOLDS = [
  { value: 0, color: "green" },
  { value: 100, color: "yellow" },
  { value: 500, color: "red" },
];

export function addPerformancePanels(
  builder: dashboard.DashboardBuilder,
  prometheusDatasource: Datasource,
  buildFilter: BuildFilter,
): void {
  builder.withRow(new dashboard.RowBuilder("Performance Metrics"));

  builder.withPanel(
    createTimeseriesPanel({
      title: "Hash Collisions",
      description: "Rate of hash collisions",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `rate(node_zfs_arc_hash_collisions{${buildFilter()}}[5m])`,
          legend: "Collisions/s",
        },
      ],
      unit: "ops",
      thresholds: [
        { value: 0, color: "green" },
        { value: 1000, color: "yellow" },
        { value: 5000, color: "red" },
      ],
      gridPos: { x: 0, y: 45, w: 12, h: 8 },
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Hash Chain Max Length",
      description: "Maximum hash chain length",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `node_zfs_arc_hash_chain_max{${buildFilter()}}`,
          legend: "Max Chain Length",
        },
      ],
      unit: "short",
      thresholds: [
        { value: 0, color: "green" },
        { value: 20, color: "yellow" },
        { value: 50, color: "red" },
      ],
      gridPos: { x: 12, y: 45, w: 12, h: 8 },
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Eviction Skips",
      description: "Rate of eviction skips (lock contention indicator)",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `rate(node_zfs_arc_evict_skip{${buildFilter()}}[5m])`,
          legend: "Evict Skips/s",
        },
      ],
      unit: "ops",
      thresholds: SKIP_RATE_THRESHOLDS,
      gridPos: { x: 0, y: 53, w: 12, h: 8 },
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Access Skips",
      description: "Rate of access skips (lock contention indicator)",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `rate(node_zfs_arc_access_skip{${buildFilter()}}[5m])`,
          legend: "Access Skips/s",
        },
      ],
      unit: "ops",
      thresholds: SKIP_RATE_THRESHOLDS,
      gridPos: { x: 12, y: 53, w: 12, h: 8 },
    }),
  );
}
