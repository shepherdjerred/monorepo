import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { createBrowserDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/browser/index.ts";

export function createBrowserChart(app: App) {
  const chart = new Chart(app, "browser", {
    namespace: "browser",
    disableResourceNameHashes: true,
  });
  new Namespace(chart, "browser-namespace", {
    metadata: {
      name: "browser",
      labels: {
        "pod-security.kubernetes.io/enforce": "privileged",
        "pod-security.kubernetes.io/audit": "restricted",
        "pod-security.kubernetes.io/warn": "restricted",
      },
    },
  });
  createBrowserDeployment(chart);
  return chart;
}
