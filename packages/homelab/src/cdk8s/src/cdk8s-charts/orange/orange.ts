import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { closeActivationGate } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/activation.ts";
import {
  ORANGE_ACTIVE,
  createOrangeDeployment,
} from "@shepherdjerred/homelab/cdk8s/src/resources/orange/index.ts";

/** Prepared service: the chart is published inactive until its gate opens. */
export function createOrangeChart(app: App, active = ORANGE_ACTIVE) {
  const chart = new Chart(app, "orange", {
    namespace: "orange",
    disableResourceNameHashes: true,
  });
  if (!active) return closeActivationGate(chart);
  new Namespace(chart, "orange-namespace", { metadata: { name: "orange" } });
  createOrangeDeployment(chart);
  return chart;
}
