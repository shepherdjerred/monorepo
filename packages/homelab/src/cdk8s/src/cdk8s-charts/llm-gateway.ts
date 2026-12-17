import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { closeActivationGate } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/activation.ts";
import {
  LLM_GATEWAY_ACTIVE,
  createLlmGatewayDeployment,
} from "@shepherdjerred/homelab/cdk8s/src/resources/llm-gateway/index.ts";

/** Prepared service: the chart is published inactive until its gate opens. */
export function createLlmGatewayChart(app: App, active = LLM_GATEWAY_ACTIVE) {
  const chart = new Chart(app, "llm-gateway", {
    namespace: "llm-gateway",
    disableResourceNameHashes: true,
  });
  if (!active) return closeActivationGate(chart);
  new Namespace(chart, "llm-gateway-namespace", {
    metadata: { name: "llm-gateway" },
  });
  createLlmGatewayDeployment(chart);
  return chart;
}
