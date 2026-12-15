/**
 * Shared Grafana panel builders.
 */
import * as common from "@grafana/grafana-foundation-sdk/common";
import * as dashboard from "@grafana/grafana-foundation-sdk/dashboard";
import * as prometheus from "@grafana/grafana-foundation-sdk/prometheus";
import * as stat from "@grafana/grafana-foundation-sdk/stat";
import * as timeseries from "@grafana/grafana-foundation-sdk/timeseries";

const PROMETHEUS_DS = {
  type: "prometheus",
  uid: "Prometheus",
};

export type ThresholdStep = { value: number; color: string };
type PanelDatasource = { type: string; uid: string };

export function createAbsoluteThresholds(
  steps: ThresholdStep[],
): dashboard.ThresholdsConfigBuilder {
  return new dashboard.ThresholdsConfigBuilder()
    .mode(dashboard.ThresholdsMode.Absolute)
    .steps(steps);
}

export function createStatPanel(options: {
  title: string;
  description?: string;
  datasource?: PanelDatasource;
  query: string;
  legend: string;
  gridPos: { x: number; y: number; w: number; h: number };
  unit?: string;
  decimals?: number;
  graphMode?: common.BigValueGraphMode;
  instant?: boolean;
  thresholds?: ThresholdStep[];
}) {
  const target = new prometheus.DataqueryBuilder()
    .expr(options.query)
    .legendFormat(options.legend);

  if (options.instant === true) {
    target.instant();
  }

  const panel = new stat.PanelBuilder()
    .title(options.title)
    .datasource(options.datasource ?? PROMETHEUS_DS)
    .withTarget(target)
    .unit(options.unit ?? "short")
    .colorMode(common.BigValueColorMode.Value)
    .graphMode(options.graphMode ?? common.BigValueGraphMode.Area)
    .gridPos(options.gridPos);

  if (options.description !== undefined) {
    panel.description(options.description);
  }

  if (options.decimals !== undefined) {
    panel.decimals(options.decimals);
  }

  if (options.thresholds !== undefined) {
    panel.thresholds(createAbsoluteThresholds(options.thresholds));
  }

  return panel;
}

export function createTimeseriesPanel(options: {
  title: string;
  description?: string;
  datasource?: PanelDatasource;
  targets: { query: string; legend: string }[];
  gridPos: { x: number; y: number; w: number; h: number };
  unit?: string;
  decimals?: number;
  fillOpacity?: number;
  noValue?: string;
  thresholds?: ThresholdStep[];
  /**
   * Stack the series. `referenceLegends` names the series (by legend) that stay
   * out of the stack and draw as dashed lines instead: limits and totals to
   * compare the stack against.
   */
  stacked?: { referenceLegends: readonly string[] };
}) {
  const panel = new timeseries.PanelBuilder()
    .title(options.title)
    .datasource(options.datasource ?? PROMETHEUS_DS)
    .unit(options.unit ?? "short")
    .lineWidth(2)
    .fillOpacity(options.fillOpacity ?? 10)
    .gridPos(options.gridPos);

  if (options.description !== undefined) {
    panel.description(options.description);
  }

  if (options.decimals !== undefined) {
    panel.decimals(options.decimals);
  }

  if (options.noValue !== undefined) {
    panel.noValue(options.noValue);
  }

  if (options.thresholds !== undefined) {
    panel.thresholds(createAbsoluteThresholds(options.thresholds));
  }

  if (options.stacked !== undefined) {
    panel
      .fillOpacity(40)
      .stacking(
        new common.StackingConfigBuilder().mode(common.StackingMode.Normal),
      );
    for (const legend of options.stacked.referenceLegends) {
      panel.overrideByName(legend, [
        { id: "custom.stacking", value: { mode: "none", group: "A" } },
        { id: "custom.fillOpacity", value: 0 },
        { id: "custom.lineStyle", value: { fill: "dash", dash: [10, 10] } },
      ]);
    }
  }

  for (const target of options.targets) {
    panel.withTarget(
      new prometheus.DataqueryBuilder()
        .expr(target.query)
        .legendFormat(target.legend),
    );
  }

  return panel;
}
