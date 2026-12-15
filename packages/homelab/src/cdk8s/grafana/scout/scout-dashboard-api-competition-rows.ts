import * as dashboard from "@grafana/grafana-foundation-sdk/dashboard";
import { createTimeseriesPanel } from "@shepherdjerred/homelab/cdk8s/grafana/shared/dashboard-panels.ts";

import {
  buildScoutFilter,
  type PrometheusDatasource,
} from "./scout-dashboard-filter.ts";

const buildFilter = buildScoutFilter;

const RATE_ERROR_THRESHOLDS = [
  { value: 0, color: "green" },
  { value: 0.01, color: "yellow" },
  { value: 0.1, color: "red" },
];

const FAILURE_PER_MIN_THRESHOLDS = [
  { value: 0, color: "green" },
  { value: 0.01, color: "yellow" },
  { value: 1, color: "red" },
];

/**
 * Adds the "API Activity" and "Competition leaderboard chart" rows.
 * Extracted into its own file to keep `createScoutDashboard` under the
 * 400-line ESLint cap.
 */
export function addApiAndCompetitionRows(
  builder: dashboard.DashboardBuilder,
  prometheusDatasource: PrometheusDatasource,
): void {
  // Row 5: API Activity
  builder.withRow(
    new dashboard.RowBuilder("API Activity").gridPos({
      x: 0,
      y: 72,
      w: 24,
      h: 1,
    }),
  );

  // Riot API Request Rate
  builder.withPanel(
    createTimeseriesPanel({
      title: "Riot API Request Rate",
      description: "Requests per second to Riot API",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `sum by (environment) (rate(riot_api_requests_total{${buildFilter()}}[5m]))`,
          legend: "{{environment}}",
        },
      ],
      unit: "reqps",
      gridPos: { x: 0, y: 73, w: 12, h: 8 },
    }),
  );

  // Database Query Rate
  builder.withPanel(
    createTimeseriesPanel({
      title: "Database Query Rate",
      description: "Database queries per second",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `sum by (environment) (rate(database_queries_total{${buildFilter()}}[5m]))`,
          legend: "{{environment}}",
        },
      ],
      unit: "reqps",
      gridPos: { x: 12, y: 73, w: 12, h: 8 },
    }),
  );

  // Reports Generated
  builder.withPanel(
    createTimeseriesPanel({
      title: "Reports Generated",
      description: "Match reports generated per minute",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `sum by (environment) (rate(reports_generated_total{${buildFilter()}}[5m])) * 60`,
          legend: "{{environment}}",
        },
      ],
      unit: "short",
      gridPos: { x: 0, y: 81, w: 8, h: 8 },
    }),
  );

  // Reports Failed
  builder.withPanel(
    createTimeseriesPanel({
      title: "Reports Failed",
      description: "Match report generation failures per minute",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `sum by (environment) (rate(reports_failed_total{${buildFilter()}}[5m])) * 60 or on() vector(0)`,
          legend: "{{environment}}",
        },
      ],
      unit: "short",
      thresholds: FAILURE_PER_MIN_THRESHOLDS,
      gridPos: { x: 8, y: 81, w: 8, h: 8 },
    }),
  );

  // Riot API Errors
  builder.withPanel(
    createTimeseriesPanel({
      title: "Riot API Errors",
      description: "All errors from Riot API by HTTP status",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `sum by (environment, http_status) (rate(riot_api_errors_total{${buildFilter()}}[5m])) or on() vector(0)`,
          legend: "{{environment}} - {{http_status}}",
        },
      ],
      unit: "reqps",
      thresholds: RATE_ERROR_THRESHOLDS,
      gridPos: { x: 16, y: 81, w: 8, h: 8 },
    }),
  );

  // Participant Mismatches (known Riot API bug). `or on() vector(0)` so the
  // panel shows a flat 0 line when no mismatches have occurred (counter
  // never incremented), instead of "No data".
  builder.withPanel(
    createTimeseriesPanel({
      title: "Participant Mismatches",
      description:
        "Riot API metadata/info participant inconsistencies per minute",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `sum by (environment) (rate(participant_mismatch_total{${buildFilter()}}[5m])) * 60 or on() vector(0)`,
          legend: "{{environment}}",
        },
      ],
      unit: "short",
      thresholds: FAILURE_PER_MIN_THRESHOLDS,
      gridPos: { x: 0, y: 89, w: 24, h: 8 },
    }),
  );

  // Riot API App Rate Limit Usage
  builder.withPanel(
    createTimeseriesPanel({
      title: "Riot API App Rate Limit Usage",
      description:
        "Fraction of Riot's app-wide rate limit consumed, per window (X-App-Rate-Limit-Count / X-App-Rate-Limit)",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `riot_api_app_rate_limit_count{${buildFilter()}} / riot_api_app_rate_limit_limit{${buildFilter()}}`,
          legend: "{{environment}} - {{route}} - {{window_seconds}}s",
        },
      ],
      unit: "percentunit",
      thresholds: [
        { value: 0, color: "green" },
        { value: 0.7, color: "yellow" },
        { value: 0.9, color: "red" },
      ],
      gridPos: { x: 0, y: 97, w: 24, h: 8 },
    }),
  );

  // Row 6: Competition leaderboard chart
  builder.withRow(
    new dashboard.RowBuilder("Competition leaderboard chart").gridPos({
      x: 0,
      y: 105,
      w: 24,
      h: 1,
    }),
  );

  // Render duration p50 / p95 by criteria type
  builder.withPanel(
    createTimeseriesPanel({
      title: "Chart render duration p50 / p95",
      description:
        "End-to-end time to build a competition leaderboard chart attachment (load snapshots, render SVG via ECharts, rasterize via resvg)",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `histogram_quantile(0.5, sum by (environment, criteria_type, le) (rate(leaderboard_chart_render_duration_seconds_bucket{${buildFilter()}}[5m])))`,
          legend: "p50 {{environment}} - {{criteria_type}}",
        },
        {
          query: `histogram_quantile(0.95, sum by (environment, criteria_type, le) (rate(leaderboard_chart_render_duration_seconds_bucket{${buildFilter()}}[5m])))`,
          legend: "p95 {{environment}} - {{criteria_type}}",
        },
      ],
      unit: "s",
      fillOpacity: 5,
      gridPos: { x: 0, y: 106, w: 12, h: 8 },
    }),
  );

  // Render outcome rate (success / error / skipped)
  builder.withPanel(
    createTimeseriesPanel({
      title: "Chart render outcomes",
      description:
        "Rate of leaderboard chart render attempts by outcome status",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `sum by (environment, status) (rate(leaderboard_chart_renders_total{${buildFilter()}}[5m])) * 60`,
          legend: "{{environment}} - {{status}}",
        },
      ],
      unit: "short",
      thresholds: RATE_ERROR_THRESHOLDS,
      gridPos: { x: 12, y: 106, w: 12, h: 8 },
    }),
  );

  // PNG size distribution — catches blank-render regressions and pathological growth
  builder.withPanel(
    createTimeseriesPanel({
      title: "Chart PNG size p50 / p95",
      description:
        "Bytes produced by resvg per chart. p95 dropping toward 0 implies blank renders; spikes above ~800 KB warrant investigation.",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `histogram_quantile(0.5, sum by (environment, le) (rate(leaderboard_chart_png_bytes_bucket{${buildFilter()}}[15m])))`,
          legend: "p50 {{environment}}",
        },
        {
          query: `histogram_quantile(0.95, sum by (environment, le) (rate(leaderboard_chart_png_bytes_bucket{${buildFilter()}}[15m])))`,
          legend: "p95 {{environment}}",
        },
      ],
      unit: "bytes",
      fillOpacity: 5,
      gridPos: { x: 0, y: 114, w: 12, h: 8 },
    }),
  );

  // S3 snapshot fetch latency
  builder.withPanel(
    createTimeseriesPanel({
      title: "Snapshot fetch latency p95",
      description:
        "S3 latency for historical leaderboard snapshot operations (list = ListObjectsV2 per competition; get = single GetObject)",
      datasource: prometheusDatasource,
      targets: [
        {
          query: `histogram_quantile(0.95, sum by (environment, operation, le) (rate(leaderboard_snapshot_fetch_duration_seconds_bucket{${buildFilter()}}[5m])))`,
          legend: "{{environment}} - {{operation}}",
        },
      ],
      unit: "s",
      gridPos: { x: 12, y: 114, w: 12, h: 8 },
    }),
  );
}
