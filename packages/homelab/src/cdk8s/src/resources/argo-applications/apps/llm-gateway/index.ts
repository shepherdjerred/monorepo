import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";

export function createLlmGatewayApp(chart: Chart) {
  return createFirstPartyApplication(chart, {
    name: "llm-gateway",
    namespace: "llm-gateway",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
