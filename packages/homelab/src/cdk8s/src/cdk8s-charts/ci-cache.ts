import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { createCiCacheDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/ci-cache/index.ts";

export function createCiCacheChart(app: App) {
  const chart = new Chart(app, "ci-cache", {
    namespace: "ci-cache",
    disableResourceNameHashes: true,
  });
  new Namespace(chart, "ci-cache-namespace", {
    metadata: { name: "ci-cache" },
  });
  createCiCacheDeployment(chart);
  return chart;
}
