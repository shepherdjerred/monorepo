import * as dashboard from "@grafana/grafana-foundation-sdk/dashboard";
import { createTimeseriesPanel } from "./shared/dashboard-panels.ts";

function slowTickFraction(scope: string, bound: string): string {
  const rate = `sum(rate(thestorm_tick_duration_seconds_count{${scope}}[5m]))`;
  return `1 - sum(rate(thestorm_tick_duration_seconds_bucket{${scope},le="${bound}"}[5m])) / (${rate} > 0)`;
}

export function addCapacityRow(
  builder: dashboard.DashboardBuilder,
  scope: string,
  pod: string,
): void {
  const podNode = `max by (node) (kube_pod_info{${pod},node!=""})`;
  builder.withRow(new dashboard.RowBuilder("Capacity"));
  builder.withPanel(
    createTimeseriesPanel({
      title: "Slow ticks (5m)",
      description:
        "Share of completed ticks over each threshold. The health sample age above still shows a tick in progress during a stall.",
      targets: [
        { query: slowTickFraction(scope, "0.05"), legend: "over 50 ms" },
        { query: slowTickFraction(scope, "0.1"), legend: "over 100 ms" },
      ],
      unit: "percentunit",
      gridPos: { x: 0, y: 84, w: 8, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Main tick thread CPU",
      description:
        "CPU time used by Paper's tick thread. 100% is one logical CPU.",
      targets: [
        {
          query: `sum(rate(thestorm_main_thread_cpu_seconds_total{${scope}}[5m]))`,
          legend: "tick thread",
        },
      ],
      unit: "percentunit",
      gridPos: { x: 8, y: 84, w: 8, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Node CPU and I/O pressure",
      description:
        "Share of time with tasks waiting on the node where the TSMC pod was scheduled.",
      targets: [
        {
          query: `max by (node) (rate(node_pressure_cpu_waiting_seconds_total[5m])) and on (node) ${podNode}`,
          legend: "CPU ({{node}})",
        },
        {
          query: `max by (node) (rate(node_pressure_io_waiting_seconds_total[5m])) and on (node) ${podNode}`,
          legend: "I/O ({{node}})",
        },
      ],
      unit: "percentunit",
      gridPos: { x: 16, y: 84, w: 8, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Chunk loads per world",
      description:
        "Newly generated and existing chunks loaded per second, averaged over 5 minutes.",
      targets: [
        {
          query: `sum by (world, kind) (rate(thestorm_world_chunk_loads_total{${scope}}[5m]))`,
          legend: "{{world}} ({{kind}})",
        },
      ],
      gridPos: { x: 0, y: 92, w: 12, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Tickable block entities per world",
      description:
        "Block entities eligible to tick, including hoppers and other blocks that do work over time.",
      targets: [
        {
          query: `sum by (world) (thestorm_world_tickable_block_entities{${scope}})`,
          legend: "{{world}}",
        },
      ],
      gridPos: { x: 12, y: 92, w: 12, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Survival governor level",
      targets: [
        {
          query: `thestorm_simulation_level{${scope}}`,
          legend: "level",
        },
      ],
      gridPos: { x: 0, y: 100, w: 8, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Effective simulation distance",
      targets: [
        {
          query: `thestorm_simulation_distance{${scope}}`,
          legend: "chunks",
        },
      ],
      gridPos: { x: 8, y: 100, w: 8, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Effective spawn caps",
      description: "Per-player caps applied to governed survival worlds.",
      targets: [
        {
          query: `thestorm_monster_spawn_limit{${scope}}`,
          legend: "monsters",
        },
        { query: `thestorm_animal_spawn_limit{${scope}}`, legend: "animals" },
      ],
      gridPos: { x: 16, y: 100, w: 8, h: 8 },
    }),
  );
}
