import * as common from "@grafana/grafana-foundation-sdk/common";
import * as dashboard from "@grafana/grafana-foundation-sdk/dashboard";
import { exportDashboardWithHelmEscaping } from "./dashboard-export.ts";
import { addCapacityRow } from "./minecraft-tsmc-capacity-panels.ts";
import { addVoiceChatRow } from "./minecraft-tsmc-voice-panels.ts";
import {
  createStatPanel,
  createTimeseriesPanel,
  type ThresholdStep,
} from "./shared/dashboard-panels.ts";

// The Storm plugin's /metrics contract (packages/the-storm, stats module),
// scraped from minecraft-tsmc-0 by the ServiceMonitor in
// src/misc/minecraft/tsmc-metrics.ts. Gauges refresh from a main-thread
// sample every 15 s.
const SCOPE = 'namespace="minecraft-tsmc"';
const POD = `${SCOPE},pod="minecraft-tsmc-0"`;

/** Paper's 20 TPS tick budget, matching the TsmcTickTimeHigh alert. */
const MSPT_THRESHOLDS: ThresholdStep[] = [
  { value: 0, color: "green" },
  { value: 40, color: "yellow" },
  { value: 50, color: "red" },
];
const TPS_THRESHOLDS: ThresholdStep[] = [
  { value: 0, color: "red" },
  { value: 18, color: "yellow" },
  { value: 19.5, color: "green" },
];
const SAMPLE_AGE_THRESHOLDS: ThresholdStep[] = [
  { value: 0, color: "green" },
  { value: 30, color: "yellow" },
  { value: 60, color: "red" },
];
const QUIET_COUNT_THRESHOLDS: ThresholdStep[] = [
  { value: 0, color: "green" },
  { value: 1, color: "red" },
];

export const TSMC_PING_P95_QUERY = `histogram_quantile(0.95, sum by (le) (rate(thestorm_player_ping_milliseconds_bucket{${SCOPE}}[5m])))`;
export const TSMC_UNEXPECTED_WORLD_CHANGES_QUERY = `sum(increase(thestorm_world_changes_total{${SCOPE},unexpected="true"}[$__range])) or on() vector(0)`;

function thresholdLine(): common.GraphThresholdsStyleConfigBuilder {
  return new common.GraphThresholdsStyleConfigBuilder().mode(
    common.GraphThresholdsStyleMode.Dashed,
  );
}

function addHeadlineRow(builder: dashboard.DashboardBuilder): void {
  builder.withRow(new dashboard.RowBuilder("Headline"));
  const stats: Omit<Parameters<typeof createStatPanel>[0], "gridPos">[] = [
    {
      title: "TPS (5m)",
      query: `thestorm_tps{${SCOPE},window="5m"}`,
      legend: "TPS",
      thresholds: TPS_THRESHOLDS,
      decimals: 2,
    },
    {
      title: "MSPT (avg)",
      query: `thestorm_mspt_milliseconds{${SCOPE},stat="avg"}`,
      legend: "avg",
      unit: "ms",
      thresholds: MSPT_THRESHOLDS,
      decimals: 1,
    },
    {
      title: "Health sample age",
      description:
        "Seconds since the last main-thread sample. It grows while the main thread is stalled; the exporter itself runs off-thread.",
      query: `thestorm_health_sample_age_seconds{${SCOPE}}`,
      legend: "age",
      unit: "s",
      thresholds: SAMPLE_AGE_THRESHOLDS,
    },
    {
      title: "Players online",
      query: `thestorm_players_online{${SCOPE}}`,
      legend: "players",
    },
    {
      title: "Unexpected world changes",
      description:
        "Completed world changes the plugin did not expect for their route, over the selected range.",
      query: TSMC_UNEXPECTED_WORLD_CHANGES_QUERY,
      legend: "unexpected",
      thresholds: QUIET_COUNT_THRESHOLDS,
    },
    {
      title: "Keepalive timeouts",
      description: "Keepalive-timeout kicks over the selected range.",
      query: `sum(increase(thestorm_keepalive_timeouts_total{${SCOPE}}[$__range])) or on() vector(0)`,
      legend: "timeouts",
      thresholds: QUIET_COUNT_THRESHOLDS,
    },
  ];
  for (const [index, stat] of stats.entries()) {
    builder.withPanel(
      createStatPanel({
        ...stat,
        instant: true,
        gridPos: { x: index * 4, y: 1, w: 4, h: 4 },
      }),
    );
  }
}

function addTickRow(builder: dashboard.DashboardBuilder): void {
  builder.withRow(new dashboard.RowBuilder("Tick health"));
  builder.withPanel(
    createTimeseriesPanel({
      title: "TPS",
      description: "Paper TPS over its 1, 5 and 15 minute windows.",
      targets: [
        { query: `thestorm_tps{${SCOPE},window="1m"}`, legend: "1m" },
        { query: `thestorm_tps{${SCOPE},window="5m"}`, legend: "5m" },
        { query: `thestorm_tps{${SCOPE},window="15m"}`, legend: "15m" },
      ],
      decimals: 2,
      thresholds: TPS_THRESHOLDS,
      gridPos: { x: 0, y: 6, w: 8, h: 8 },
    }).thresholdsStyle(thresholdLine()),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Tick time (MSPT)",
      description:
        "Tick time over the last 100 ticks. The dashed line is the 50 ms budget for 20 TPS.",
      targets: ["avg", "p50", "p95", "max"].map((stat) => ({
        query: `thestorm_mspt_milliseconds{${SCOPE},stat="${stat}"}`,
        legend: stat,
      })),
      unit: "ms",
      thresholds: MSPT_THRESHOLDS,
      gridPos: { x: 8, y: 6, w: 8, h: 8 },
    }).thresholdsStyle(thresholdLine()),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Health sample age",
      targets: [
        {
          query: `thestorm_health_sample_age_seconds{${SCOPE}}`,
          legend: "age",
        },
      ],
      unit: "s",
      thresholds: SAMPLE_AGE_THRESHOLDS,
      gridPos: { x: 16, y: 6, w: 8, h: 8 },
    }).thresholdsStyle(thresholdLine()),
  );
}

function addPlayersRow(builder: dashboard.DashboardBuilder): void {
  builder.withRow(new dashboard.RowBuilder("Players"));
  builder.withPanel(
    createTimeseriesPanel({
      title: "Players online",
      targets: [
        { query: `thestorm_players_online{${SCOPE}}`, legend: "humans" },
        { query: `thestorm_bots_online{${SCOPE}}`, legend: "bots" },
        { query: `thestorm_players_max{${SCOPE}}`, legend: "max" },
      ],
      gridPos: { x: 0, y: 15, w: 8, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Players per world",
      targets: [
        {
          query: `sum by (world) (thestorm_world_players{${SCOPE}})`,
          legend: "{{world}}",
        },
      ],
      stacked: { referenceLegends: [] },
      gridPos: { x: 8, y: 15, w: 8, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Player ping",
      description:
        "p50 and p95 from the ping histogram (each online human, observed every 15 s), plus the highest current ping.",
      targets: [
        {
          query: `histogram_quantile(0.5, sum by (le) (rate(thestorm_player_ping_milliseconds_bucket{${SCOPE}}[5m])))`,
          legend: "p50",
        },
        { query: TSMC_PING_P95_QUERY, legend: "p95" },
        {
          query: `thestorm_player_ping_max_milliseconds{${SCOPE}}`,
          legend: "max",
        },
      ],
      unit: "ms",
      gridPos: { x: 16, y: 15, w: 8, h: 8 },
    }),
  );
}

function addDisconnectsRow(builder: dashboard.DashboardBuilder): void {
  builder.withRow(new dashboard.RowBuilder("Kicks, travel and protection"));
  builder.withPanel(
    createTimeseriesPanel({
      title: "Kicks by cause (5m)",
      targets: [
        {
          query: `sum by (cause) (increase(thestorm_player_kicks_total{${SCOPE}}[5m]))`,
          legend: "{{cause}}",
        },
      ],
      gridPos: { x: 0, y: 33, w: 12, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Keepalive timeouts (5m)",
      targets: [
        {
          query: `sum(increase(thestorm_keepalive_timeouts_total{${SCOPE}}[5m]))`,
          legend: "timeouts",
        },
      ],
      gridPos: { x: 12, y: 33, w: 12, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "World changes by cause and route (5m)",
      targets: [
        {
          query: `sum by (cause, route) (increase(thestorm_world_changes_total{${SCOPE}}[5m]))`,
          legend: "{{cause}} / {{route}}",
        },
      ],
      gridPos: { x: 0, y: 41, w: 12, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Unexpected world changes (5m)",
      targets: [
        {
          query: `sum by (from, to, cause) (increase(thestorm_world_changes_total{${SCOPE},unexpected="true"}[5m]))`,
          legend: "{{from}} to {{to}} ({{cause}})",
        },
      ],
      gridPos: { x: 12, y: 41, w: 12, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Protection denials by action and reason (5m)",
      targets: [
        {
          query: `sum by (action, reason) (increase(thestorm_protection_denials_total{${SCOPE}}[5m]))`,
          legend: "{{action}} / {{reason}}",
        },
      ],
      gridPos: { x: 0, y: 49, w: 24, h: 8 },
    }),
  );
}

function addWorldLoadRow(builder: dashboard.DashboardBuilder): void {
  builder.withRow(new dashboard.RowBuilder("World load"));
  builder.withPanel(
    createTimeseriesPanel({
      title: "Loaded chunks per world",
      targets: [
        {
          query: `sum by (world) (thestorm_world_loaded_chunks{${SCOPE}})`,
          legend: "{{world}}",
        },
      ],
      gridPos: { x: 0, y: 58, w: 12, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Entities per world",
      targets: [
        {
          query: `sum by (world) (thestorm_world_entities{${SCOPE}})`,
          legend: "{{world}}",
        },
      ],
      gridPos: { x: 12, y: 58, w: 12, h: 8 },
    }),
  );
}

function addRuntimeRow(builder: dashboard.DashboardBuilder): void {
  builder.withRow(new dashboard.RowBuilder("JVM and pod"));
  builder.withPanel(
    createTimeseriesPanel({
      title: "JVM heap",
      targets: [
        { query: `thestorm_jvm_heap_used_bytes{${SCOPE}}`, legend: "used" },
        { query: `thestorm_jvm_heap_max_bytes{${SCOPE}}`, legend: "max" },
      ],
      unit: "bytes",
      gridPos: { x: 0, y: 67, w: 12, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "GC time",
      description: "Share of wall time spent in each collector.",
      targets: [
        {
          query: `sum by (gc) (rate(thestorm_jvm_gc_seconds_total{${SCOPE}}[5m]))`,
          legend: "{{gc}}",
        },
      ],
      unit: "percentunit",
      gridPos: { x: 12, y: 67, w: 12, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Pod CPU",
      description:
        "cAdvisor usage against the kube-state-metrics request. The pod has no CPU limit.",
      targets: [
        {
          query: `sum(rate(container_cpu_usage_seconds_total{${POD},container!=""}[5m]))`,
          legend: "cores",
        },
        {
          query: `sum(kube_pod_container_resource_requests{${POD},resource="cpu"})`,
          legend: "request",
        },
      ],
      gridPos: { x: 0, y: 75, w: 12, h: 8 },
    }),
  );
  builder.withPanel(
    createTimeseriesPanel({
      title: "Pod memory",
      targets: [
        {
          query: `sum(container_memory_working_set_bytes{${POD},container!=""})`,
          legend: "working set",
        },
        {
          query: `sum(kube_pod_container_resource_requests{${POD},resource="memory"})`,
          legend: "request",
        },
        {
          query: `sum(kube_pod_container_resource_limits{${POD},resource="memory"})`,
          legend: "limit",
        },
      ],
      unit: "bytes",
      gridPos: { x: 12, y: 75, w: 12, h: 8 },
    }),
  );
}

/** Game health for The Storm (minecraft-tsmc). */
export function createMinecraftTsmcDashboard() {
  const builder = new dashboard.DashboardBuilder("TSMC game health")
    .uid("tsmc-game-health")
    .tags(["minecraft", "the-storm", "tsmc"])
    .time({ from: "now-6h", to: "now" })
    .refresh("30s")
    .timezone("browser");
  addHeadlineRow(builder);
  addTickRow(builder);
  addPlayersRow(builder);
  addVoiceChatRow(builder, SCOPE);
  addDisconnectsRow(builder);
  addWorldLoadRow(builder);
  addRuntimeRow(builder);
  addCapacityRow(builder, SCOPE, POD);
  return builder.build();
}

export function exportMinecraftTsmcDashboardJson(): string {
  return exportDashboardWithHelmEscaping(createMinecraftTsmcDashboard());
}
