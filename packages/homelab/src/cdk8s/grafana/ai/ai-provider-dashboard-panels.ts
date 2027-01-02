import * as prometheus from "@grafana/grafana-foundation-sdk/prometheus";
import * as timeseries from "@grafana/grafana-foundation-sdk/timeseries";

export const PROMETHEUS_DATASOURCE = {
  type: "prometheus",
  uid: "Prometheus",
};

export function createTimeseriesPanel(options: {
  title: string;
  description: string;
  targets: { query: string; legend: string }[];
  gridPos: { x: number; y: number; w: number; h: number };
  unit?: string | undefined;
}) {
  const basePanel = new timeseries.PanelBuilder()
    .title(options.title)
    .description(options.description)
    .datasource(PROMETHEUS_DATASOURCE)
    .unit(options.unit ?? "short")
    .lineWidth(2)
    .fillOpacity(10)
    .gridPos(options.gridPos);

  return options.targets.reduce(
    (panel, target) =>
      panel.withTarget(
        new prometheus.DataqueryBuilder()
          .expr(target.query)
          .legendFormat(target.legend),
      ),
    basePanel,
  );
}
