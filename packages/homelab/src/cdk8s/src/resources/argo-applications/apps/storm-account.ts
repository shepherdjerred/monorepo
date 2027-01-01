import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";

export function createStormAccountApp(chart: Chart) {
  return createFirstPartyApplication(chart, {
    name: "storm-account",
    namespace: "storm-account",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
