import * as dashboard from "@grafana/grafana-foundation-sdk/dashboard";
import type * as timeseries from "@grafana/grafana-foundation-sdk/timeseries";

export type TimeSeriesPanelOptions = {
  title: string;
  description?: string;
  targets: { expr: string; legend: string }[];
  gridPos: { x: number; y: number; w: number; h: number };
  unit?: string;
};

export function addNativeVideoPanels(
  builder: dashboard.DashboardBuilder,
  timeSeriesPanel: (options: TimeSeriesPanelOptions) => timeseries.PanelBuilder,
  scope: string,
): void {
  builder.withRow(new dashboard.RowBuilder("Wii and GameCube video"));
  builder.withPanel(
    timeSeriesPanel({
      title: "Frames captured, repeated and shown",
      description:
        "A steady output rate can include repeated source frames. Painted frames are summed across browser viewers.",
      targets: [
        {
          expr: `sum by (game, stage) (rate(arcade_media_frames_total{${scope}}[5m]))`,
          legend: "{{game}} {{stage}}",
        },
      ],
      gridPos: { x: 0, y: 79, w: 12, h: 8 },
      unit: "hertz",
    }),
  );
  builder.withPanel(
    timeSeriesPanel({
      title: "Frame gaps and GPU readback p95",
      targets: [
        {
          expr: `histogram_quantile(0.95, sum by (le, game, stage) (rate(arcade_media_frame_gap_ms_bucket{${scope}}[5m])))`,
          legend: "{{game}} {{stage}} gap",
        },
        {
          expr: `histogram_quantile(0.95, sum by (le, game) (rate(arcade_media_readback_ms_bucket{${scope}}[5m])))`,
          legend: "{{game}} readback",
        },
      ],
      gridPos: { x: 12, y: 79, w: 12, h: 8 },
      unit: "ms",
    }),
  );
  builder.withPanel(
    timeSeriesPanel({
      title: "Video bridge and browser socket backlog",
      targets: [
        {
          expr: `max by (game) (arcade_media_bridge_video_backlog_bytes{${scope}})`,
          legend: "{{game}} bridge",
        },
        {
          expr: `max(driver_feed_client_buffer_bytes{${scope}})`,
          legend: "Browser WebSocket",
        },
      ],
      gridPos: { x: 0, y: 87, w: 12, h: 8 },
      unit: "bytes",
    }),
  );
  builder.withPanel(
    timeSeriesPanel({
      title: "Browser recovery and Discord frame drops",
      targets: [
        {
          expr: `sum by (game) (increase(arcade_media_decoder_resets_total{${scope}}[5m]))`,
          legend: "{{game}} decoder resets",
        },
        {
          expr: `sum by (reason) (increase(driver_feed_units_dropped_total{${scope}}[5m]))`,
          legend: "Browser {{reason}}",
        },
        {
          expr: `sum by (runtime) (increase(stream_frames_dropped_total{${scope},runtime=~"mkwii|melee|brawl"}[5m]))`,
          legend: "{{runtime}} Discord drops",
        },
      ],
      gridPos: { x: 12, y: 87, w: 12, h: 8 },
    }),
  );
  builder.withPanel(
    timeSeriesPanel({
      title: "Recording storage",
      targets: [
        {
          expr: `arcade_recording_bytes{${scope}}`,
          legend: "Used and reserved bytes",
        },
      ],
      gridPos: { x: 0, y: 95, w: 12, h: 8 },
      unit: "bytes",
    }),
  );
  builder.withPanel(
    timeSeriesPanel({
      title: "Recording results (1h)",
      targets: [
        {
          expr: `sum by (game, result) (increase(arcade_recording_runs_total{${scope}}[1h]))`,
          legend: "{{game}} {{result}}",
        },
      ],
      gridPos: { x: 12, y: 95, w: 12, h: 8 },
    }),
  );
}
