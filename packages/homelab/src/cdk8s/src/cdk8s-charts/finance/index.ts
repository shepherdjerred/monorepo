import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { createFinanceDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/finance/index.ts";

export function createFinanceChart(app: App) {
  const chart = new Chart(app, "finance", {
    namespace: "finance",
    disableResourceNameHashes: true,
  });
  new Namespace(chart, "finance-namespace", { metadata: { name: "finance" } });
  createFinanceDeployment(chart);
  return chart;
}
