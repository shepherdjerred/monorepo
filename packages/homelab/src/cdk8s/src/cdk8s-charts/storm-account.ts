import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { createStormAccountDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/storm-account/index.ts";

export function createStormAccountChart(app: App) {
  const chart = new Chart(app, "storm-account", {
    namespace: "storm-account",
    disableResourceNameHashes: true,
  });
  new Namespace(chart, "storm-account-namespace", {
    metadata: { name: "storm-account" },
  });
  createStormAccountDeployment(chart);
  return chart;
}
