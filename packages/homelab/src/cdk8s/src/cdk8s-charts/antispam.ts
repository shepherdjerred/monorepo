import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { closeActivationGate } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/activation.ts";
import {
  ANTISPAM_ACTIVE,
  createAntispamDeployment,
} from "@shepherdjerred/homelab/cdk8s/src/resources/antispam/index.ts";

/** Prepared service: the chart is published inactive until its gate opens. */
export function createAntispamChart(app: App, active = ANTISPAM_ACTIVE) {
  const chart = new Chart(app, "antispam", {
    namespace: "antispam",
    disableResourceNameHashes: true,
  });
  if (!active) return closeActivationGate(chart);
  new Namespace(chart, "antispam-namespace", {
    metadata: { name: "antispam" },
  });
  createAntispamDeployment(chart);
  return chart;
}
