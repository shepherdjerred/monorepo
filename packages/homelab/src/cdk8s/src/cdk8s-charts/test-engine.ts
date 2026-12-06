import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { closeActivationGate } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/activation.ts";
import {
  TEST_ENGINE_ACTIVE,
  createTestEngineDeployment,
} from "@shepherdjerred/homelab/cdk8s/src/resources/test-engine/index.ts";

/** Prepared service: the chart is published inactive until its gate opens. */
export function createTestEngineChart(app: App, active = TEST_ENGINE_ACTIVE) {
  const chart = new Chart(app, "test-engine", {
    namespace: "test-engine",
    disableResourceNameHashes: true,
  });
  if (!active) return closeActivationGate(chart);
  new Namespace(chart, "test-engine-namespace", {
    metadata: { name: "test-engine" },
  });
  createTestEngineDeployment(chart);
  return chart;
}
