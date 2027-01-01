import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { createStormStatsDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/storm-stats/index.ts";

export function createStormStatsChart(app: App) {
  const chart = new Chart(app, "storm-stats", {
    namespace: "storm-stats",
    disableResourceNameHashes: true,
  });
  new Namespace(chart, "storm-stats-namespace", {
    metadata: { name: "storm-stats" },
  });
  createStormStatsDeployment(chart);
  return chart;
}
