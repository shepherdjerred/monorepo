import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { LLM_GATEWAY_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/llm-gateway/index.ts";

export function createLlmGatewayApp(chart: Chart, active = LLM_GATEWAY_ACTIVE) {
  if (!active) return;
  return createFirstPartyApplication(chart, {
    name: "llm-gateway",
    namespace: "llm-gateway",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
