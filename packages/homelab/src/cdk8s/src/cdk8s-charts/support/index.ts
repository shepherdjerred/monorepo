import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { createSupportDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/support/index.ts";
export function createSupportChart(app: App) {
  const chart = new Chart(app, "support", {
    namespace: "support",
    disableResourceNameHashes: true,
  });
  new Namespace(chart, "support-namespace", { metadata: { name: "support" } });
  createSupportDeployment(chart);
  return chart;
}
