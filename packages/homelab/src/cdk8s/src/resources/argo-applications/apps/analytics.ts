import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";

export function createAnalyticsApp(chart: Chart) {
  return createFirstPartyApplication(chart, {
    name: "analytics",
    namespace: "analytics",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
