import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { AGENTS_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/agents/index.ts";

export function createAgentsApp(chart: Chart, active = AGENTS_ACTIVE) {
  if (!active) return;
  return createFirstPartyApplication(chart, {
    name: "agents",
    namespace: "agents",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
