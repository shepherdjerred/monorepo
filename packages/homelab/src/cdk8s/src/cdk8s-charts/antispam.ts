import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { createAntispamDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/antispam/index.ts";

export function createAntispamChart(app: App) {
  const chart = new Chart(app, "antispam", {
    namespace: "antispam",
    disableResourceNameHashes: true,
  });
  new Namespace(chart, "antispam-namespace", {
    metadata: { name: "antispam" },
  });
  createAntispamDeployment(chart);
  return chart;
}
