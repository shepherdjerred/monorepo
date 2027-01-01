import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";

export function createStormStatsApp(chart: Chart) {
  return createFirstPartyApplication(chart, {
    name: "storm-stats",
    namespace: "storm-stats",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
