import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { closeActivationGate } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/activation.ts";
import {
  BROWSER_ACTIVE,
  createBrowserDeployment,
} from "@shepherdjerred/homelab/cdk8s/src/resources/browser/index.ts";

/** Prepared service: the chart is published inactive until its gate opens. */
export function createBrowserChart(app: App, active = BROWSER_ACTIVE) {
  const chart = new Chart(app, "browser", {
    namespace: "browser",
    disableResourceNameHashes: true,
  });
  if (!active) return closeActivationGate(chart);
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
