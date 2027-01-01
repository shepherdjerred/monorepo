import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { createOrangeDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/orange/index.ts";

export function createOrangeChart(app: App) {
  const chart = new Chart(app, "orange", {
    namespace: "orange",
    disableResourceNameHashes: true,
  });
  new Namespace(chart, "orange-namespace", { metadata: { name: "orange" } });
  createOrangeDeployment(chart);
  return chart;
}
