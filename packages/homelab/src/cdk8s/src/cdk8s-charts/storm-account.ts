import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { closeActivationGate } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/activation.ts";
import {
  STORM_ACCOUNT_ACTIVE,
  createStormAccountDeployment,
} from "@shepherdjerred/homelab/cdk8s/src/resources/storm-account/index.ts";

/** Prepared service: the chart is published inactive until its gate opens. */
export function createStormAccountChart(
  app: App,
  active = STORM_ACCOUNT_ACTIVE,
) {
  const chart = new Chart(app, "storm-account", {
    namespace: "storm-account",
    disableResourceNameHashes: true,
  });
  if (!active) return closeActivationGate(chart);
  new Namespace(chart, "storm-account-namespace", {
    metadata: { name: "storm-account" },
  });
  createStormAccountDeployment(chart);
  return chart;
}
